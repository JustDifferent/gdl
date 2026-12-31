/**
 * Deterministic pseudo random utilities (Mulberry32).
 * The same seed always yields the same sequence on every platform.
 */

export interface Rng {
  /** Float in [0, 1) */
  next(): number;
  /** Integer in [min, max] (both inclusive) */
  int(min: number, max: number): number;
  /** Uniformly pick one element (throws on empty array) */
  pick<T>(arr: readonly T[]): T;
  /** In-place Fisher–Yates shuffle, returns the same array */
  shuffle<T>(arr: T[]): T[];
  /** true with probability p */
  chance(p: number): boolean;
}

export function createRng(seed: number): Rng {
  let state = seed >>> 0;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const int = (min: number, max: number): number => {
    const lo = Math.ceil(Math.min(min, max));
    const hi = Math.floor(Math.max(min, max));
    return lo + Math.floor(next() * (hi - lo + 1));
  };

  const pick = <T>(arr: readonly T[]): T => {
    if (arr.length === 0) throw new Error('rng.pick: empty array');
    return arr[Math.floor(next() * arr.length)];
  };

  const shuffle = <T>(arr: T[]): T[] => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  };

  const chance = (p: number): boolean => next() < p;

  return { next, int, pick, shuffle, chance };
}

/** Mix several integers into a well-distributed 32-bit unsigned seed. */
export function hashSeed(...parts: number[]): number {
  let h = 0x811c9dc5 ^ parts.length;
  for (const part of parts) {
    let k = Math.floor(part) >>> 0;
    k = Math.imul(k, 0xcc9e2d51);
    k = (k << 15) | (k >>> 17);
    k = Math.imul(k, 0x1b873593);
    h ^= k;
    h = (h << 13) | (h >>> 19);
    h = (Math.imul(h, 5) + 0xe6546b64) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

function randomUint32(): number {
  const c = (globalThis as { crypto?: Crypto }).crypto;
  if (c && typeof c.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    c.getRandomValues(buf);
    return buf[0] >>> 0;
  }
  return (Math.floor(Math.random() * 4294967296) ^ (Date.now() & 0xffffffff)) >>> 0;
}

/** Fresh non-deterministic 32-bit seed (never 0). */
export function generateSeed(): number {
  const s = randomUint32();
  return s === 0 ? 0x9e3779b9 : s;
}

/** Unique-enough identifier, e.g. `run_lq2x8k_3f9a1c7b`. */
export function generateId(prefix = 'id'): string {
  const time = Date.now().toString(36);
  const rand = randomUint32().toString(16).padStart(8, '0') + randomUint32().toString(16).padStart(8, '0').slice(0, 4);
  return `${prefix}_${time}_${rand}`;
}
