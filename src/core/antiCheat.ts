import {
  GAME_CONSTANTS,
  type AntiCheatResult,
  type CellValue,
  type CompactReplayLevel,
  type LeaderboardEntry,
  type LevelData,
  type Point,
  type RunRecord,
  type TrailStep,
} from '../types/game';
import { bfsShortestPath } from './mazeGenerator';
import { cellAt, decodeRLE, isWalkable } from './rle';

/**
 * PRD 8.3 anti-cheat: trail legality + time floor + HMAC-SHA256 request signature.
 * Any anomaly is silently rejected (`valid: false`, empty signature); the reason
 * is for internal logs only and must never be shown to the player.
 */

/** Built-in client key, rotated with the app version (PRD 8.3). */
const SIGNING_KEY_VERSION = 'v2';
const SIGNING_KEY = 'dark-maze::glimmer::v2::7f3c9a1e-5b2d-4e8f-a6c0-2d91be47f083';

const MIN_GRID = 5;
const MAX_GRID = 101;

type AnyLevel = LevelData | CompactReplayLevel;

function isRunRecord(run: RunRecord | LeaderboardEntry): run is RunRecord {
  return typeof (run as RunRecord).seed === 'number' && Array.isArray((run as RunRecord).levels);
}

function samePoint(a: Point, b: Point): boolean {
  return a.x === b.x && a.y === b.y;
}

function isFiniteInt(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n);
}

/** Returns a rejection reason, or null when the level is legal. */
function validateLevel(level: AnyLevel, expectedIndex: number): string | null {
  if (!level || typeof level !== 'object') return `L${expectedIndex}: missing level`;
  if (level.index !== expectedIndex) return `L${expectedIndex}: index mismatch`;
  const { width, height } = level;
  if (!isFiniteInt(width) || !isFiniteInt(height) || width < MIN_GRID || height < MIN_GRID || width > MAX_GRID || height > MAX_GRID) {
    return `L${expectedIndex}: bad size`;
  }
  let grid: Uint8Array;
  try {
    grid = decodeRLE(level.mapRLE, width * height);
  } catch {
    return `L${expectedIndex}: corrupted map`;
  }
  const { entrance, exit } = level;
  if (!entrance || !exit || !isFiniteInt(entrance.x) || !isFiniteInt(entrance.y) || !isFiniteInt(exit.x) || !isFiniteInt(exit.y)) {
    return `L${expectedIndex}: bad endpoints`;
  }
  if (!isWalkable(cellAt(grid, width, entrance.x, entrance.y)) || !isWalkable(cellAt(grid, width, exit.x, exit.y))) {
    return `L${expectedIndex}: endpoints not walkable`;
  }

  // the claimed shortest path must be the real one (it drives the time floor)
  const real = bfsShortestPath(grid, width, height, entrance, exit);
  if (!real) return `L${expectedIndex}: unreachable exit`;
  if (level.shortestPathLength !== real.length - 1) return `L${expectedIndex}: shortest path mismatch`;

  const trail: TrailStep[] = level.trail;
  if (!Array.isArray(trail) || trail.length === 0) return `L${expectedIndex}: empty trail`;
  const first = trail[0];
  const last = trail[trail.length - 1];
  if (!first || !samePoint(first, entrance)) return `L${expectedIndex}: trail does not start at entrance`;
  if (!last || !samePoint(last, exit)) return `L${expectedIndex}: trail does not end at exit`;

  let moves = 0;
  for (let i = 0; i < trail.length; i++) {
    const step = trail[i];
    if (!step || !isFiniteInt(step.x) || !isFiniteInt(step.y) || step.x < 0 || step.y < 0 || step.x >= width || step.y >= height) {
      return `L${expectedIndex}: step ${i} out of bounds`;
    }
    if (typeof step.ts !== 'number' || !Number.isFinite(step.ts) || step.ts < 0) {
      return `L${expectedIndex}: step ${i} bad timestamp`;
    }
    if (!isWalkable(cellAt(grid, width, step.x, step.y) as CellValue)) {
      return `L${expectedIndex}: step ${i} walks through a wall`;
    }
    if (i === 0) continue;
    const prev = trail[i - 1];
    const d = Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y);
    if (d === 0) continue; // duplicate sample (e.g. resume) – harmless
    if (d === 1) {
      moves++;
      continue;
    }
    // A re-entry of the level may legitimately reset the walker to the entrance.
    if (samePoint(step, entrance)) continue;
    return `L${expectedIndex}: step ${i} jumps ${d} cells`;
  }
  if (moves < level.shortestPathLength) return `L${expectedIndex}: fewer moves than shortest path`;
  return null;
}

/** Validates a full run / leaderboard entry. Returns null when legal. */
export function validateRun(run: RunRecord | LeaderboardEntry): string | null {
  if (!run || typeof run !== 'object') return 'no run';
  if (typeof run.runId !== 'string' || run.runId.length === 0) return 'missing runId';
  if (typeof run.playerId !== 'string' || run.playerId.length === 0) return 'missing playerId';
  const levels = run.levels as AnyLevel[];
  if (!Array.isArray(levels) || levels.length === 0) return 'no levels';
  if (!isFiniteInt(run.totalLevels) || levels.length !== run.totalLevels) return 'level count mismatch';
  if (typeof run.totalMs !== 'number' || !Number.isFinite(run.totalMs) || run.totalMs <= 0) return 'bad total time';

  let shortestSum = 0;
  for (let i = 0; i < levels.length; i++) {
    const reason = validateLevel(levels[i], i + 1);
    if (reason) return reason;
    shortestSum += levels[i].shortestPathLength;
  }
  if (!isRunRecord(run)) {
    if (Array.isArray(run.difficulties) && run.difficulties.length > 0) {
      if (run.difficulties.length !== levels.length) return 'difficulty count mismatch';
      for (let i = 0; i < levels.length; i++) {
        if (run.difficulties[i] !== levels[i].difficulty) return `L${i + 1}: difficulty mismatch`;
      }
    }
  }
  if (run.totalMs < shortestSum * GAME_CONSTANTS.MIN_STEP_DURATION_MS) return 'total time below physical floor';
  return null;
}

/* ------------------------------------------------------------------ */
/*  Signature                                                          */
/* ------------------------------------------------------------------ */

/** Canonical payload: identity, timing, maps (by RLE) and every trail coordinate. */
export function buildSignaturePayload(run: RunRecord | LeaderboardEntry): string {
  const levels = run.levels as AnyLevel[];
  const parts: string[] = [
    SIGNING_KEY_VERSION,
    run.runId,
    run.playerId,
    run.name ?? '',
    String(Math.round(run.totalMs)),
    String(run.totalLevels),
    String(isRunRecord(run) ? run.reincarnationIndex : run.reincarnationCount),
  ];
  for (const lv of levels) {
    let trail = '';
    for (const s of lv.trail) trail += `${s.x},${s.y};`;
    parts.push(`${lv.index}|${lv.difficulty}|${lv.width}x${lv.height}|${lv.mapRLE}|${lv.shortestPathLength}|${trail}`);
  }
  return parts.join('\n');
}

const textEncoder = new TextEncoder();

function toHex(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

/* --- pure JS SHA-256 / HMAC fallback (non-secure contexts, e.g. http LAN) --- */

const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256(data: Uint8Array): Uint8Array {
  const bitLen = data.length * 8;
  const padded = new Uint8Array(((data.length + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);

  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const x = w[i - 15];
      const y = w[i - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + K256[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  for (let i = 0; i < 8; i++) ov.setUint32(i * 4, h[i], false);
  return out;
}

export function hmacSha256Sync(key: Uint8Array, message: Uint8Array): Uint8Array {
  const block = 64;
  let k = key.length > block ? sha256(key) : key;
  const padded = new Uint8Array(block);
  padded.set(k);
  const inner = new Uint8Array(block + message.length);
  const outer = new Uint8Array(block + 32);
  for (let i = 0; i < block; i++) {
    inner[i] = padded[i] ^ 0x36;
    outer[i] = padded[i] ^ 0x5c;
  }
  inner.set(message, block);
  outer.set(sha256(inner), block);
  k = sha256(outer);
  return k;
}

/** HMAC-SHA256 hex digest; Web Crypto when available, pure JS otherwise. */
export async function hmacSha256Hex(key: string, message: string): Promise<string> {
  const keyBytes = textEncoder.encode(key);
  const msgBytes = textEncoder.encode(message);
  const subtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (subtle && typeof subtle.importKey === 'function') {
    try {
      const cryptoKey = await subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      const sig = await subtle.sign('HMAC', cryptoKey, msgBytes);
      return toHex(new Uint8Array(sig));
    } catch {
      // fall through to the pure JS implementation
    }
  }
  return toHex(hmacSha256Sync(keyBytes, msgBytes));
}

/** Signs a run payload with the built-in key, `<keyVersion>.<hex>`. */
export async function signRun(run: RunRecord | LeaderboardEntry): Promise<string> {
  const hex = await hmacSha256Hex(SIGNING_KEY, buildSignaturePayload(run));
  return `${SIGNING_KEY_VERSION}.${hex}`;
}

/** Full PRD 8.3 verification; on success also returns the HMAC request signature. */
export async function verifyAndSignRun(run: RunRecord | LeaderboardEntry): Promise<AntiCheatResult> {
  let reason: string | null;
  try {
    reason = validateRun(run);
  } catch (err) {
    reason = `validation crashed: ${err instanceof Error ? err.message : String(err)}`;
  }
  if (reason) return { valid: false, signature: '', reason };
  try {
    const signature = await signRun(run);
    return { valid: true, signature };
  } catch (err) {
    return { valid: false, signature: '', reason: `signing failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** Server-side style check of a previously produced signature. */
export async function verifySignature(run: RunRecord | LeaderboardEntry, signature: string): Promise<boolean> {
  if (!signature) return false;
  return (await signRun(run)) === signature;
}
