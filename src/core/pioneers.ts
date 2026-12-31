import { GAME_CONSTANTS, type CompactReplayLevel, type Difficulty, type LeaderboardEntry, type LevelData, type Point, type TrailStep } from '../types/game';
import { bfsShortestPath, generateRunLevels } from './mazeGenerator';
import { createRng, hashSeed, type Rng } from './prng';
import { decodeRLE, isWalkable, cellAt } from './rle';

/**
 * Six deterministic "pioneer" clear records that seed the leaderboard.
 * Every pioneer owns a complete 80-level run with real mazes and a real,
 * 100% legal walking trail (BFS shortest path + small trial-and-error detours
 * into dead ends that are walked back), so archive replays work exactly like
 * player replays and every record passes `verifyAndSignRun`.
 */

interface PioneerProfile {
  name: string;
  seed: number;
  /** fate bias passed to the difficulty plan: -1 easy … +1 hardship */
  bias: number;
  reincarnationCount: number;
  /** per-step duration window (ms) */
  stepMs: readonly [number, number];
  /** probability of an exploratory detour at each path cell */
  explore: number;
  /** probability of a hesitation pause on a step */
  pause: number;
  /** epoch ms of the (simulated) upload */
  uploadedAt: number;
}

const PIONEERS: readonly PioneerProfile[] = [
  { name: '拾阶者', seed: 0x51a7e001, bias: 0, reincarnationCount: 0, stepMs: [380, 620], explore: 0.05, pause: 0.04, uploadedAt: Date.UTC(2026, 0, 9, 13, 24, 5) },
  { name: '微光', seed: 0x51a7e002, bias: -0.6, reincarnationCount: 1, stepMs: [450, 800], explore: 0.1, pause: 0.05, uploadedAt: Date.UTC(2026, 1, 14, 21, 2, 41) },
  { name: '无名', seed: 0x51a7e003, bias: 0.1, reincarnationCount: 3, stepMs: [550, 950], explore: 0.14, pause: 0.06, uploadedAt: Date.UTC(2026, 3, 2, 3, 47, 19) },
  { name: '夜行', seed: 0x51a7e004, bias: 0.45, reincarnationCount: 2, stepMs: [420, 720], explore: 0.12, pause: 0.05, uploadedAt: Date.UTC(2026, 5, 21, 23, 58, 2) },
  { name: '雾中人', seed: 0x51a7e005, bias: 1, reincarnationCount: 6, stepMs: [600, 1100], explore: 0.2, pause: 0.07, uploadedAt: Date.UTC(2026, 8, 30, 4, 12, 37) },
  { name: '空庭', seed: 0x51a7e006, bias: -0.25, reincarnationCount: 4, stepMs: [700, 1250], explore: 0.22, pause: 0.08, uploadedAt: Date.UTC(2026, 10, 11, 17, 30, 0) },
];

const DETOUR_DEPTH: Record<Difficulty, readonly [number, number]> = {
  easy: [2, 6],
  normal: [2, 10],
  hard: [3, 16],
};

interface WalkResult {
  trail: TrailStep[];
  elapsedMs: number;
  enterCount: number;
}

function walkLevel(level: LevelData, rng: Rng, prof: PioneerProfile): WalkResult {
  const { width, height, entrance, exit } = level;
  const grid = decodeRLE(level.mapRLE, width * height);
  const path = bfsShortestPath(grid, width, height, entrance, exit);
  if (!path) throw new Error(`pioneer: level ${level.index} unreachable`);

  const onPath = new Uint8Array(width * height);
  for (const p of path) onPath[p.y * width + p.x] = 1;
  const explored = new Uint8Array(width * height);
  const [minDepth, maxDepth] = DETOUR_DEPTH[level.difficulty];
  const minStep = Math.max(prof.stepMs[0], GAME_CONSTANTS.MIN_STEP_DURATION_MS * 2);

  const trail: TrailStep[] = [{ x: entrance.x, y: entrance.y, ts: 0 }];
  let t = 0;
  const step = (p: Point) => {
    t += rng.int(minStep, prof.stepMs[1]);
    if (rng.chance(prof.pause)) t += rng.int(600, 3500);
    trail.push({ x: p.x, y: p.y, ts: t });
  };

  const branch: Point[] = [];
  const options: Point[] = [];
  for (let i = 0; i + 1 < path.length; i++) {
    const cur = path[i];
    if (i > 0 && rng.chance(prof.explore)) {
      // trial-and-error: wander into a side corridor, then walk back
      branch.length = 0;
      let pos = cur;
      const depth = rng.int(minDepth, maxDepth);
      for (let d = 0; d < depth; d++) {
        options.length = 0;
        const cand: Point[] = [
          { x: pos.x, y: pos.y - 1 },
          { x: pos.x + 1, y: pos.y },
          { x: pos.x, y: pos.y + 1 },
          { x: pos.x - 1, y: pos.y },
        ];
        for (const c of cand) {
          if (!isWalkable(cellAt(grid, width, c.x, c.y))) continue;
          if (c.y < 0 || c.y >= height) continue;
          const idx = c.y * width + c.x;
          if (onPath[idx] || explored[idx]) continue;
          options.push(c);
        }
        if (options.length === 0) break;
        pos = rng.pick(options);
        explored[pos.y * width + pos.x] = 1;
        branch.push(pos);
        step(pos);
      }
      if (branch.length > 0) {
        t += rng.int(300, 1400); // the moment of realising it is a dead end
        for (let j = branch.length - 2; j >= 0; j--) step(branch[j]);
        step(cur);
      }
    }
    step(path[i + 1]);
  }

  const enterCount =
    1 + (rng.chance(level.difficulty === 'hard' ? 0.5 : level.difficulty === 'normal' ? 0.2 : 0.05) ? rng.int(1, 2) : 0);
  return { trail, elapsedMs: t + rng.int(400, 1600), enterCount };
}

function buildPioneer(prof: PioneerProfile, index: number): LeaderboardEntry {
  const totalLevels = GAME_CONSTANTS.DEFAULT_TOTAL_LEVELS;
  const levels = generateRunLevels(prof.seed, totalLevels, { difficultyBias: prof.bias });
  const rng = createRng(hashSeed(prof.seed, 0x7a11));
  const compact: CompactReplayLevel[] = [];
  let totalMs = 0;
  for (const lv of levels) {
    const walk = walkLevel(lv, rng, prof);
    totalMs += walk.elapsedMs;
    compact.push({
      index: lv.index,
      difficulty: lv.difficulty,
      width: lv.width,
      height: lv.height,
      mapRLE: lv.mapRLE,
      entrance: { ...lv.entrance },
      exit: { ...lv.exit },
      shortestPathLength: lv.shortestPathLength,
      enterCount: walk.enterCount,
      elapsedMs: walk.elapsedMs,
      stepCount: walk.trail.length - 1,
      trail: walk.trail,
    });
  }
  return {
    runId: `pioneer_${index + 1}_${prof.seed.toString(36)}`,
    playerId: `pioneer_${index + 1}`,
    name: prof.name,
    totalMs,
    reincarnationCount: prof.reincarnationCount,
    clearedAt: prof.uploadedAt - 1000 * (20 + index * 7),
    uploadedAt: prof.uploadedAt,
    isPublic: true,
    isLocalPlayer: false,
    totalLevels,
    difficulties: compact.map((l) => l.difficulty),
    levels: compact,
  };
}

let cache: LeaderboardEntry[] | null = null;

/** Deterministic pioneer records (generated once, then cached; ~100 ms cold). */
export function getSeededPioneers(): LeaderboardEntry[] {
  if (!cache) cache = PIONEERS.map((p, i) => buildPioneer(p, i));
  // shallow copies so callers can decorate entries without touching the cache
  return cache.map((e) => ({ ...e }));
}

/** True for ids produced by `getSeededPioneers`. */
export function isPioneerRunId(runId: string): boolean {
  return runId.startsWith('pioneer_');
}
