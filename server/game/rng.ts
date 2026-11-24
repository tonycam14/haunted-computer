/**
 * Deterministic, seedable pseudo-random number generator.
 *
 * Uses mulberry32: a small, fast, well-distributed 32-bit generator. The same
 * seed always produces the same sequence, which the spec requires so that board
 * generation and enemy behavior are reproducible for testing (acceptance A02)
 * and for resumable saves.
 */
export class SeededRng {
  private state: number;

  constructor(seed: number) {
    // Normalize to a 32-bit unsigned integer.
    this.state = seed >>> 0;
  }

  /** Returns a float in [0, 1). */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** Returns an integer in [min, max] inclusive. */
  nextInt(min: number, max: number): number {
    if (max < min) throw new Error(`nextInt: max (${max}) < min (${min})`);
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** Fisher-Yates shuffle in place, deterministic under the seed. */
  shuffle<T>(arr: T[]): T[] {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = this.nextInt(0, i);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  }

  /** Picks one element deterministically. */
  pick<T>(arr: readonly T[]): T {
    if (arr.length === 0) throw new Error("pick: empty array");
    return arr[this.nextInt(0, arr.length - 1)];
  }
}
