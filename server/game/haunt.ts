/**
 * Shared haunt director - scare selection and haunt level model.
 *
 * Spec section 6 / acceptance A06, A07:
 *  - hauntLevel 0..5. +1 per failed run (cap 5). -1 on first disk completion (floor 0).
 *  - Weighted seeded selection among eligible preloaded scares.
 *  - Do not repeat either of the two most recent FULL scares when another
 *    eligible option exists.
 *  - Cooldown (30s) across immediate retries uses an eerie substitute, not a
 *    repeated loud lunge.
 *  - Intensity: Off / Mild / Full.
 */
import { SeededRng } from "./rng.js";
import type { GameId, ScareCatalogContent, ScareSchema } from "../content/schemas.js";
import type { z } from "zod";

type Scare = z.infer<typeof ScareSchema>;

export type Intensity = "off" | "mild" | "full";

export interface HauntProfile {
  hauntLevel: number; // 0..5
  recentScareIds: string[]; // most-recent-first
  completedDisks: Set<string>;
}

export const MAX_HAUNT = 5;

export function createHauntProfile(): HauntProfile {
  return { hauntLevel: 0, recentScareIds: [], completedDisks: new Set() };
}

export function onRunFailed(profile: HauntProfile): void {
  profile.hauntLevel = Math.min(MAX_HAUNT, profile.hauntLevel + 1);
}

/** First completion of a given disk reduces haunt by one. Returns true if a fragment is newly granted. */
export function onDiskCompleted(profile: HauntProfile, fragmentId: string): boolean {
  if (profile.completedDisks.has(fragmentId)) return false;
  profile.completedDisks.add(fragmentId);
  profile.hauntLevel = Math.max(0, profile.hauntLevel - 1);
  return true;
}

export interface ScareSelectionContext {
  gameId: GameId;
  /** Seconds since the last full scare; used to decide cooldown substitution. */
  secondsSinceLastFullScare: number;
  repeatedFailures: boolean;
  intensity: Intensity;
  /** Unique per-failure event id, also used as the selection seed. */
  eventSeed: number;
}

export interface ScareDecision {
  scareId: string;
  /** "full" plays the loud sequence; "quiet" plays the eerie substitute. */
  mode: "full" | "quiet";
  durationMs: number;
  /** The text to present (full sequence vs quiet equivalent). */
  presentation: string;
}

function seedFromString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Chooses a scare deterministically from the catalog given the context.
 *
 * Eligibility: triggerFit includes gameId OR is a universal entry; highHauntOnly
 * respected via profile; repeatedFailuresOnly respected.
 */
export function selectScare(
  catalog: ScareCatalogContent,
  profile: HauntProfile,
  ctx: ScareSelectionContext,
): ScareDecision {
  // Off intensity: always an eerie, non-startling transition.
  const inCooldown = ctx.secondsSinceLastFullScare < catalog.cooldownSeconds;

  const eligible = catalog.scares.filter((s) => {
    const fits = s.triggerFit.includes(ctx.gameId);
    if (!fits) return false;
    if (s.highHauntOnly && profile.hauntLevel < MAX_HAUNT) return false;
    if (s.repeatedFailuresOnly && !ctx.repeatedFailures) return false;
    return true;
  });

  // During cooldown, prefer a cooldown-substitute scare if one is eligible.
  if (inCooldown) {
    const substitute =
      eligible.find((s) => s.cooldownSubstitute) ??
      catalog.scares.find((s) => s.cooldownSubstitute && s.triggerFit.includes(ctx.gameId)) ??
      eligible[0];
    if (substitute) {
      return {
        scareId: substitute.id,
        mode: "quiet",
        durationMs: substitute.durationMs,
        presentation: substitute.quiet,
      };
    }
  }

  // Remove the two most recent FULL scares if alternatives remain.
  const recentTwo = profile.recentScareIds.slice(0, 2);
  let pool = eligible.filter((s) => !recentTwo.includes(s.id));
  if (pool.length === 0) pool = eligible;
  if (pool.length === 0) {
    // No eligible option at all: fall back to any cooldown substitute quietly.
    const anySub = catalog.scares.find((s) => s.cooldownSubstitute) ?? catalog.scares[0];
    return { scareId: anySub.id, mode: "quiet", durationMs: anySub.durationMs, presentation: anySub.quiet };
  }

  // Weighted seeded selection. Weight high-haunt scares slightly higher at high haunt.
  const rng = new SeededRng(ctx.eventSeed ^ seedFromString(ctx.gameId));
  const weighted: Scare[] = [];
  for (const s of pool) {
    const weight = s.highHauntOnly ? 2 : 1;
    for (let i = 0; i < weight; i++) weighted.push(s);
  }
  const chosen = rng.pick(weighted);

  const mode: "full" | "quiet" = ctx.intensity === "off" ? "quiet" : "full";
  const presentation = mode === "full" ? chosen.sequence : chosen.quiet;

  // Record full scares for repeat-avoidance.
  if (mode === "full") {
    profile.recentScareIds.unshift(chosen.id);
    profile.recentScareIds = profile.recentScareIds.slice(0, 4);
  }

  // Mild shortens the sequence a touch; Off is quiet already.
  const durationMs =
    ctx.intensity === "mild" ? Math.round(chosen.durationMs * 0.7) : chosen.durationMs;

  return { scareId: chosen.id, mode, durationMs, presentation };
}
