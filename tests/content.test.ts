// Content schemas: strict objects plus cross-reference checks. Each case breaks a
// copy of the shipped JSON in one way and asserts the matching check rejects it.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { ZodType } from "zod";
import { loadAllContent, CONTENT_ROOT } from "../server/content/loader.js";
import {
  NumberCrunchSchema,
  MissingDirectorySchema,
  CryptRunnerSchema,
  OdellLakeSchema,
  PersonaSchema,
  ScareCatalogSchema,
  BoardConfigSchema,
} from "../server/content/schemas.js";

const raw = (file: string) => JSON.parse(readFileSync(join(CONTENT_ROOT, file), "utf8"));
const FILES: Array<[string, ZodType]> = [
  ["games/number-crunch.json", NumberCrunchSchema],
  ["games/missing-directory.json", MissingDirectorySchema],
  ["games/crypt-runner.json", CryptRunnerSchema],
  ["games/odell-lake.json", OdellLakeSchema],
  ["persona/caretaker.json", PersonaSchema],
  ["scares/catalog.json", ScareCatalogSchema],
];

/** Parses, expects failure, and returns "path: message" strings for matching. */
function issues(schema: ZodType, data: unknown): string[] {
  const r = schema.safeParse(data);
  expect(r.success, "expected the schema to reject this").toBe(false);
  return r.error!.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
}
const has = (list: string[], text: string) => expect(list.some((s) => s.includes(text)), list.join("\n")).toBe(true);

describe("shipped content", () => {
  it("every file passes its strict schema, and parsing drops nothing", () => {
    expect(() => loadAllContent()).not.toThrow();
    for (const [file, schema] of FILES) {
      const data = raw(file);
      expect(schema.parse(data), file).toEqual(data);
    }
  });

  it("an unknown field anywhere is rejected, never stripped", () => {
    for (const [file, schema] of FILES) has(issues(schema, { ...raw(file), surprise: 1 }), "surprise");
    const nc = raw("games/number-crunch.json");
    nc.stages[0].board.surprise = 1;
    has(issues(NumberCrunchSchema, nc), "stages.0.board");
    const md = raw("games/missing-directory.json");
    md.puzzle[1].surprise = 1;
    has(issues(MissingDirectorySchema, md), "puzzle.1");
    const sc = raw("scares/catalog.json");
    sc.scares[0].surprise = 1;
    has(issues(ScareCatalogSchema, sc), "scares.0");
  });
});

describe("Number Crunch board config", () => {
  const ok = { minValid: 8, maxValid: 12, minInvalid: 8, valueMin: 1, valueMax: 30 };
  it("accepts the shipped shape", () => expect(BoardConfigSchema.safeParse(ok).success).toBe(true));
  it("rejects minValid > maxValid", () => has(issues(BoardConfigSchema, { ...ok, minValid: 13 }), "minValid (13) exceeds maxValid"));
  it("rejects valueMin > valueMax", () => has(issues(BoardConfigSchema, { ...ok, valueMin: 31 }), "valueMin (31) exceeds valueMax"));
  it("rejects more tiles than the 28 the board can hold", () => {
    has(issues(BoardConfigSchema, { ...ok, minValid: 10, maxValid: 10, minInvalid: 19 }), "exceeds 28 tiles");
    // minValid + minInvalid fits, but maxValid valid tiles plus minInvalid would not.
    has(issues(BoardConfigSchema, { ...ok, minInvalid: 17 }), "exceeds 28 tiles");
    expect(BoardConfigSchema.safeParse({ ...ok, minInvalid: 16 }).success).toBe(true);
  });
  it("rejects a value range with no right (or no wrong) answers for the rule", () => {
    const nc = raw("games/number-crunch.json");
    nc.stages[1].board = { ...nc.stages[1].board, valueMin: 24, valueMax: 28 }; // no primes in 24..28
    has(issues(NumberCrunchSchema, nc), "both valid and invalid");
  });
  it("rejects stages out of order", () => {
    const nc = raw("games/number-crunch.json");
    nc.stages[2].index = 5;
    has(issues(NumberCrunchSchema, nc), "stage index 5 should be 2");
  });
});

describe("Missing Directory", () => {
  const md = () => raw("games/missing-directory.json");

  it("hints live on each step: no top-level hints", () => {
    has(issues(MissingDirectorySchema, { ...md(), hints: ["Look around."] }), "hints");
  });
  it("each step needs a non-empty list of non-empty hints of at most 90 characters", () => {
    const missing = md(); delete missing.puzzle[0].hints;
    has(issues(MissingDirectorySchema, missing), "puzzle.0.hints");
    const empty = md(); empty.puzzle[1].hints = [];
    has(issues(MissingDirectorySchema, empty), "puzzle.1.hints");
    const blank = md(); blank.puzzle[2].hints[1] = "";
    has(issues(MissingDirectorySchema, blank), "puzzle.2.hints.1");
    const long = md(); long.puzzle[2].hints[0] = "x".repeat(91);
    has(issues(MissingDirectorySchema, long), "puzzle.2.hints.0");
  });
  it("the start directory must exist", () => {
    has(issues(MissingDirectorySchema, { ...md(), start: "/NOWHERE" }), "start directory /NOWHERE does not exist");
  });
  it("every object a directory lists must exist", () => {
    const c = md(); c.directories["/LAB"].objects.push("GHOST.EXE");
    has(issues(MissingDirectorySchema, c), "object GHOST.EXE does not exist");
  });
  it("every hazardKey must exist in hazards", () => {
    const c = md(); c.objects.VOID.hazardKey = "voidUSE";
    has(issues(MissingDirectorySchema, c), "hazard voidUSE does not exist");
  });
  it("puzzle items, targets and granted items must exist", () => {
    for (const [i, field] of [[0, "item"], [1, "target"], [1, "grantsItem"]] as const) {
      const c = md(); c.puzzle[i][field] = "NOPE";
      has(issues(MissingDirectorySchema, c), `puzzle.${i}.${field}: object NOPE does not exist`);
    }
  });
  it("ids and names match their keys", () => {
    const c = md(); c.objects.LAMP.id = "LANTERN";
    has(issues(MissingDirectorySchema, c), "should equal its key LAMP");
  });
  it("only commands the parser implements are allowed", () => {
    const c = md(); c.allowedCommands.push("SHELL");
    has(issues(MissingDirectorySchema, c), "allowedCommands");
  });
});

describe("Crypt Runner", () => {
  it("rows must match the declared size and use legend characters", () => {
    const wide = raw("games/crypt-runner.json"); wide.maps[0].rows[3] += ".";
    has(issues(CryptRunnerSchema, wide), "maps.0.rows.3");
    const odd = raw("games/crypt-runner.json");
    odd.maps[1].rows[5] = odd.maps[1].rows[5].replace(".", "?");
    has(issues(CryptRunnerSchema, odd), "character '?' is not in the legend");
  });
});

describe("Odell Lake", () => {
  const od = () => raw("games/odell-lake.json");

  it("outcomeText requires every *_neutral line", () => {
    for (const a of ["eat", "chase", "ignore", "shallow", "deep"]) {
      const c = od(); delete c.outcomeText[`${a}_neutral`];
      has(issues(OdellLakeSchema, c), `outcomeText.${a}_neutral`);
    }
  });
  it("outcomeText rejects unknown keys", () => {
    const c = od(); c.outcomeText.eat_nuetral = "typo";
    has(issues(OdellLakeSchema, c), "eat_nuetral");
  });
  it("the matrix has a row for every species", () => {
    const c = od(); delete c.matrix.chub;
    has(issues(OdellLakeSchema, c), "no matrix row for species chub");
  });
  it("each row covers every creature except the species itself", () => {
    const missing = od(); delete missing.matrix.whitefish.osprey;
    has(issues(OdellLakeSchema, missing), "matrix.whitefish.osprey: missing creature osprey");
    const self = od(); self.matrix.chub.chub = { eat: 0, chase: 0, ignore: 0, shallow: 0, deep: 0 };
    has(issues(OdellLakeSchema, self), "does not meet its own kind");
    const unknown = od(); unknown.matrix.chub.kraken = { eat: 0, chase: 0, ignore: 0, shallow: 0, deep: 0 };
    has(issues(OdellLakeSchema, unknown), "creature kraken does not exist");
  });
  it("each cell row has every action and nothing else", () => {
    const missing = od(); delete missing.matrix.chub.otter.deep;
    has(issues(OdellLakeSchema, missing), "matrix.chub.otter.deep");
    const extra = od(); extra.matrix.chub.otter.sing = 3;
    has(issues(OdellLakeSchema, extra), "sing");
  });
  it("matrix rows must belong to real species", () => {
    const c = od(); c.matrix.otter = c.matrix.chub;
    has(issues(OdellLakeSchema, c), "species otter does not exist");
  });
});

describe("Persona", () => {
  const p = () => raw("persona/caretaker.json");

  it("uses boot_whispers; the camelCase bootWhispers is rejected", () => {
    const c = p(); c.bootWhispers = c.boot_whispers; delete c.boot_whispers;
    has(issues(PersonaSchema, c), "bootWhispers");
  });
  it("fallback pools are never empty", () => {
    const c = p(); c.fallbacks.haunt_ambient = [];
    has(issues(PersonaSchema, c), "fallbacks.haunt_ambient");
  });
  it("needs failure_taunt and a failure pool for every disk, including failure_odell-lake", () => {
    for (const kind of ["failure_taunt", "failure_odell-lake", "failure_crypt-runner"]) {
      const c = p(); delete c.fallbacks[kind];
      has(issues(PersonaSchema, c), `missing fallback pool ${kind}`);
    }
  });
  it("fallback lines are at most 90 characters", () => {
    const c = p(); c.fallbacks.failure_taunt[0].line = "y".repeat(91);
    has(issues(PersonaSchema, c), "fallbacks.failure_taunt.0.line");
  });
});

describe("Scare catalog", () => {
  it("triggerFit only names real games", () => {
    const c = raw("scares/catalog.json"); c.scares[0].triggerFit = ["number-crunch", "pong"];
    has(issues(ScareCatalogSchema, c), "scares.0.triggerFit.1");
  });
  it("scare ids are distinct", () => {
    const c = raw("scares/catalog.json"); c.scares[1].id = c.scares[0].id;
    has(issues(ScareCatalogSchema, c), "scare ids must be distinct");
  });
  it("every game keeps an always-eligible scare", () => {
    const c = raw("scares/catalog.json");
    c.scares = c.scares.filter((s: { id: string }) => s.id !== "deep_mouth" && s.id !== "disk_knock");
    // wrong_reflection needs repeated failures and behind_monitor needs max haunt.
    has(issues(ScareCatalogSchema, c), "no always-eligible scare for odell-lake");
  });
});
