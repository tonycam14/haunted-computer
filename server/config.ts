/**
 * Runtime configuration and in-memory credential state.
 *
 * Spec section 9 / acceptance A10:
 *  - Default credential storage is PROCESS MEMORY. Never persisted to settings
 *    JSON, SQLite, logs, or client exports.
 *  - Config is read from the environment at startup and may be changed at
 *    runtime through the API. Nothing here is saved to disk.
 *  - The API never echoes credential values; only whether one is available.
 */
export type Mode = "offline" | "live";

/** AWS region names such as us-east-1 or ap-southeast-2. Anything else is rejected. */
export const REGION_PATTERN = /^[a-z]{2}(-[a-z]+)+-\d$/;

export function isValidRegion(region: string): boolean {
  return REGION_PATTERN.test(region);
}

export interface PublicConfig {
  mode: Mode;
  region: string | null;
  modelId: string | null;
  credentialAvailable: boolean;
  credentialSource: "env" | "memory" | "none";
  dataDir: string;
  modelRequestBudget: number;
}

interface CredentialState {
  key: string | null;
  source: "env" | "memory" | "none";
}

export class AppConfig {
  mode: Mode;
  region: string | null;
  modelId: string | null;
  readonly dataDir: string;
  modelRequestBudget: number;
  modelRequestsUsed = 0;

  // Credentials live ONLY here, in process memory, unless the user opts into OS
  // credential storage (not wired to disk in this module).
  private credential: CredentialState = { key: null, source: "none" };

  constructor(dataDir: string) {
    this.dataDir = dataDir;
    // Environment precedence.
    this.mode = (process.env.HAUNTED_LAB_MODE as Mode) === "live" ? "live" : "offline";
    this.region = null;
    const envRegion = process.env.AWS_REGION;
    if (envRegion !== undefined && envRegion.length > 0) {
      if (isValidRegion(envRegion)) {
        this.region = envRegion;
      } else {
        // The value is not printed: env values are treated as sensitive.
        console.warn("AWS_REGION is not a valid AWS region name (for example us-east-1); ignoring it.");
      }
    }
    this.modelId = process.env.BEDROCK_MODEL_ID ?? null;
    this.modelRequestBudget = 20;

    const envKey = process.env.AWS_BEARER_TOKEN_BEDROCK;
    if (envKey && envKey.trim().length > 0 && !envKey.startsWith("<")) {
      this.credential = { key: envKey, source: "env" };
    }
  }

  setCredential(key: string): void {
    if (this.credential.source === "env") {
      // Do not let an API call overwrite an env-provided credential silently.
      return;
    }
    this.credential = { key, source: "memory" };
  }

  clearCredential(): void {
    if (this.credential.source === "env") return;
    this.credential = { key: null, source: "none" };
  }

  getCredential(): string | null {
    return this.credential.key;
  }

  credentialAvailable(): boolean {
    return this.credential.key !== null;
  }

  /** Public view - NEVER includes the credential value itself. */
  toPublic(): PublicConfig {
    return {
      mode: this.mode,
      region: this.region,
      modelId: this.modelId,
      credentialAvailable: this.credentialAvailable(),
      credentialSource: this.credential.source,
      dataDir: this.dataDir,
      modelRequestBudget: this.modelRequestBudget,
    };
  }

  /** Returns true if a request may proceed within the session budget. */
  canSpendRequest(): boolean {
    return this.mode === "live" && this.credentialAvailable() && this.modelRequestsUsed < this.modelRequestBudget;
  }

  spendRequest(): void {
    this.modelRequestsUsed += 1;
  }
}
