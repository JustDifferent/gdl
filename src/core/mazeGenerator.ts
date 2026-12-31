import { CELL, type CellValue, type Difficulty, type LevelData, type Point } from '../types/game';
import { createRng, hashSeed, type Rng } from './prng';
import { encodeRLE, isWalkable } from './rle';

/* ------------------------------------------------------------------ */
/*  Difficulty parameters (PRD 5.3 / 5.7)                              */
/* ------------------------------------------------------------------ */

export interface DifficultyParams {
  /** Grid edge length in tiles (odd number, includes border walls) */
  size: number;
  /** Growing-tree: probability to extend the newest cell until the exit is reached (long winding backbone) */
  backboneNewest: number;
  /** Growing-tree: probability to extend the newest cell after the exit was reached (lower = branchier) */
  fillNewest: number;
  /** Target share of maze cells that are dead ends (degree 1) */
  deadEndTarget: number;
  /** Share of remaining internal walls knocked down to create loops */
  loopRatio: number;
  /** Shortest path target window (steps) */
  pathMin: number;
  pathMax: number;
  interferenceMin: number;
  interferenceMax: number;
  interferenceTypes: readonly CellValue[];
}

export const DIFFICULTY_PARAMS: Readonly<Record<Difficulty, DifficultyParams>> = {
  easy: {
    size: 15,
    backboneNewest: 0.92,
    fillNewest: 0.92,
    deadEndTarget: 0.15,
    loopRatio: 0,
    pathMin: 18,
    pathMax: 32,
    interferenceMin: 0,
    interferenceMax: 0,
    interferenceTypes: [],
  },
  normal: {
    size: 21,
    backboneNewest: 0.85,
    fillNewest: 0.15,
    deadEndTarget: 0.3,
    loopRatio: 0.05,
    pathMin: 35,
    pathMax: 65,
    interferenceMin: 1,
    interferenceMax: 2,
    interferenceTypes: [CELL.RIFT, CELL.MIST],
  },
  hard: {
    size: 27,
    backboneNewest: 1,
    fillNewest: 0,
    deadEndTarget: 0.45,
    loopRatio: 0.15,
    pathMin: 55,
    pathMax: 110,
    interferenceMin: 3,
    interferenceMax: 5,
    interferenceTypes: [CELL.RIFT, CELL.MIST, CELL.FAKE_WALL],
  },
};

/**
 * Per life-stage difficulty weights [easy, normal, hard].
 * Raw weights average ~34% / 39% / 27%; after the hard guarantees (first 3
 * levels easy, a forced normal after 3 hards in a row) a run lands at
 * roughly 35% / 40% / 25%.
 * Stage 0 is mostly easy, stage 7 mostly hard; every level may float one tier
 * around its baseline which keeps the "random fate" feeling.
 */
const STAGE_WEIGHTS: ReadonlyArray<readonly [number, number, number]> = [
  [0.8, 0.2, 0.0],
  [0.6, 0.35, 0.05],
  [0.4, 0.45, 0.15],
  [0.3, 0.5, 0.2],
  [0.25, 0.5, 0.25],
  [0.18, 0.42, 0.4],
  [0.12, 0.36, 0.52],
  [0.08, 0.3, 0.62],
];

const MAX_ATTEMPTS = 10;

/* ------------------------------------------------------------------ */
/*  BFS                                                                */
/* ------------------------------------------------------------------ */

let bfsPrev = new Int32Array(0);
let bfsQueue = new Int32Array(0);

/**
 * Shortest walkable path from start to end (both inclusive).
 * Steps = path.length - 1. Returns null when unreachable / invalid endpoints.
 */
export function bfsShortestPath(
  grid: Uint8Array,
  width: number,
  height: number,
  start: Point,
  end: Point,
): Point[] | null {
  const total = width * height;
  if (grid.length < total) return null;
  const inside = (p: Point) =>
    Number.isInteger(p.x) && Number.isInteger(p.y) && p.x >= 0 && p.y >= 0 && p.x < width && p.y < height;
  if (!inside(start) || !inside(end)) return null;
  const s = start.y * width + start.x;
  const e = end.y * width + end.x;
  if (!isWalkable(grid[s] as CellValue) || !isWalkable(grid[e] as CellValue)) return null;
  if (s === e) return [{ x: start.x, y: start.y }];

  if (bfsPrev.length < total) {
    bfsPrev = new Int32Array(total);
    bfsQueue = new Int32Array(total);
  }
  const prev = bfsPrev;
  const queue = bfsQueue;
  prev.fill(-2, 0, total);
  prev[s] = -1;
  let head = 0;
  let tail = 0;
  queue[tail++] = s;
  let found = false;
  while (head < tail) {
    const c = queue[head++];
    if (c === e) {
      found = true;
      break;
    }
    const cx = c % width;
    const cy = (c - cx) / width;
    // up, right, down, left
    if (cy > 0) {
      const n = c - width;
      if (prev[n] === -2 && isWalkable(grid[n] as CellValue)) {
        prev[n] = c;
        queue[tail++] = n;
      }
    }
    if (cx < width - 1) {
      const n = c + 1;
      if (prev[n] === -2 && isWalkable(grid[n] as CellValue)) {
        prev[n] = c;
        queue[tail++] = n;
      }
    }
    if (cy < height - 1) {
      const n = c + width;
      if (prev[n] === -2 && isWalkable(grid[n] as CellValue)) {
        prev[n] = c;
        queue[tail++] = n;
      }
    }
    if (cx > 0) {
      const n = c - 1;
      if (prev[n] === -2 && isWalkable(grid[n] as CellValue)) {
        prev[n] = c;
        queue[tail++] = n;
      }
    }
  }
  if (!found) return null;
  const path: Point[] = [];
  for (let c = e; c !== -1; c = prev[c]) {
    const x = c % width;
    path.push({ x, y: (c - x) / width });
  }
  path.reverse();
  return path;
}

/* ------------------------------------------------------------------ */
/*  Difficulty distribution (PRD 5.4)                                  */
/* ------------------------------------------------------------------ */

export function stageIndexFor(index: number, totalLevels: number): number {
  return Math.min(7, Math.max(0, Math.floor(((index - 1) * 8) / totalLevels)));
}

/**
 * Deterministic difficulty plan for a run.
 * @param bias -1..1, shifts the fate towards easy (negative) or hard (positive).
 *             0 = PRD baseline distribution. Hard guarantees always apply.
 */
export function assignDifficulties(seed: number, totalLevels: number, bias = 0): Difficulty[] {
  const rng = createRng(hashSeed(seed, 0x0d1ff1c));
  const b = Math.max(-1, Math.min(1, bias));
  const target: readonly [number, number, number] = b >= 0 ? [0, 0, 1] : [1, 0, 0];
  const mix = Math.abs(b);
  const out: Difficulty[] = [];
  let hardStreak = 0;
  for (let index = 1; index <= totalLevels; index++) {
    let d: Difficulty;
    if (index <= 3) {
      d = 'easy';
    } else if (hardStreak >= 3) {
      d = 'normal';
    } else {
      const base = STAGE_WEIGHTS[stageIndexFor(index, totalLevels)];
      const we = base[0] * (1 - mix) + target[0] * mix;
      const wn = base[1] * (1 - mix) + target[1] * mix;
      const wh = base[2] * (1 - mix) + target[2] * mix;
      const r = rng.next() * (we + wn + wh);
      d = r < we ? 'easy' : r < we + wn ? 'normal' : 'hard';
    }
    hardStreak = d === 'hard' ? hardStreak + 1 : 0;
    out.push(d);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/*  Maze construction                                                  */
/* ------------------------------------------------------------------ */

interface MazeCandidate {
  grid: Uint8Array;
  path: Point[];
  deadEndRatio: number;
}

/** Nearest odd column to the horizontal middle (random tie-break). */
function middleOddX(width: number, rng: Rng): number {
  const mid = Math.floor(width / 2);
  if (mid % 2 === 1) return mid;
  return rng.chance(0.5) ? mid - 1 : mid + 1;
}

/** Share of maze "cells" (odd, odd tiles) that are dead ends. */
export function computeDeadEndRatio(grid: Uint8Array, width: number, height: number): number {
  let cells = 0;
  let dead = 0;
  for (let y = 1; y < height - 1; y += 2) {
    for (let x = 1; x < width - 1; x += 2) {
      const i = y * width + x;
      if (!isWalkable(grid[i] as CellValue)) continue;
      cells++;
      let deg = 0;
      if (isWalkable(grid[i - 1] as CellValue)) deg++;
      if (isWalkable(grid[i + 1] as CellValue)) deg++;
      if (isWalkable(grid[i - width] as CellValue)) deg++;
      if (isWalkable(grid[i + width] as CellValue)) deg++;
      if (deg === 1) dead++;
    }
  }
  return cells === 0 ? 0 : dead / cells;
}

function buildMaze(rng: Rng, p: DifficultyParams, entrance: Point, exit: Point): MazeCandidate | null {
  const W = p.size;
  const H = p.size;
  const cw = (W - 1) >> 1;
  const ch = (H - 1) >> 1;
  const cells = cw * ch;
  const grid = new Uint8Array(W * H).fill(CELL.WALL);
  const tileOf = (c: number) => {
    const cx = c % cw;
    const cy = (c - cx) / cw;
    return (2 * cy + 1) * W + 2 * cx + 1;
  };
  /** wall tile between two orthogonally adjacent cells */
  const wallBetween = (a: number, b: number) => (tileOf(a) + tileOf(b)) >> 1;

  const startCell = ((entrance.y - 1) >> 1) * cw + ((entrance.x - 1) >> 1);
  const exitCell = ((exit.y - 1) >> 1) * cw + ((exit.x - 1) >> 1);

  /* 1. growing tree (recursive backtracker blended with random selection) */
  const visited = new Uint8Array(cells);
  const deg = new Uint8Array(cells);
  const active: number[] = [startCell];
  visited[startCell] = 1;
  grid[tileOf(startCell)] = CELL.FLOOR;
  let reachedExit = startCell === exitCell;
  const nbuf: number[] = [];
  while (active.length > 0) {
    const pNewest = reachedExit ? p.fillNewest : p.backboneNewest;
    const ai = rng.next() < pNewest ? active.length - 1 : Math.floor(rng.next() * active.length);
    const c = active[ai];
    const cx = c % cw;
    const cy = (c - cx) / cw;
    nbuf.length = 0;
    if (cy > 0 && !visited[c - cw]) nbuf.push(c - cw);
    if (cx < cw - 1 && !visited[c + 1]) nbuf.push(c + 1);
    if (cy < ch - 1 && !visited[c + cw]) nbuf.push(c + cw);
    if (cx > 0 && !visited[c - 1]) nbuf.push(c - 1);
    if (nbuf.length === 0) {
      // order-preserving removal keeps the "newest = last" backtracker semantic
      active.splice(ai, 1);
      continue;
    }
    const n = nbuf[Math.floor(rng.next() * nbuf.length)];
    visited[n] = 1;
    grid[wallBetween(c, n)] = CELL.FLOOR;
    grid[tileOf(n)] = CELL.FLOOR;
    deg[c]++;
    deg[n]++;
    active.push(n);
    if (n === exitCell) reachedExit = true;
  }

  /* helpers over the cell graph (edges = opened walls) */
  const parent = new Int32Array(cells);
  const dist = new Int32Array(cells);
  const queue = new Int32Array(cells);
  /** BFS from sources over open edges; fills parent/dist (-2 = unreached). Stops early at `stop`. */
  const cellBfs = (sources: readonly number[], stop: number) => {
    parent.fill(-2);
    let head = 0;
    let tail = 0;
    for (const s of sources) {
      parent[s] = -1;
      dist[s] = 0;
      queue[tail++] = s;
    }
    while (head < tail) {
      const c = queue[head++];
      if (c === stop) return;
      const cx = c % cw;
      const cy = (c - cx) / cw;
      for (let d = 0; d < 4; d++) {
        let n = -1;
        if (d === 0 && cy > 0) n = c - cw;
        else if (d === 1 && cx < cw - 1) n = c + 1;
        else if (d === 2 && cy < ch - 1) n = c + cw;
        else if (d === 3 && cx > 0) n = c - 1;
        if (n < 0 || parent[n] !== -2 || grid[wallBetween(c, n)] !== CELL.FLOOR) continue;
        parent[n] = c;
        dist[n] = dist[c] + 1;
        queue[tail++] = n;
      }
    }
  };
  /** Cells of the (tree) path entrance → exit. */
  const solutionCells = (): number[] => {
    cellBfs([startCell], exitCell);
    const out: number[] = [];
    for (let c = exitCell; c !== -1; c = parent[c]) out.push(c);
    return out.reverse();
  };

  const wallTiles: number[] = [];
  const wallA: number[] = [];
  const wallB: number[] = [];
  for (let c = 0; c < cells; c++) {
    const cx = c % cw;
    const cy = (c - cx) / cw;
    if (cx < cw - 1) {
      wallTiles.push(wallBetween(c, c + 1));
      wallA.push(c);
      wallB.push(c + 1);
    }
    if (cy < ch - 1) {
      wallTiles.push(wallBetween(c, c + cw));
      wallA.push(c);
      wallB.push(c + cw);
    }
  }

  /* 2. edge-swap rewiring to raise the dead-end share (stays a perfect maze) */
  let leaves = 0;
  for (let c = 0; c < cells; c++) if (deg[c] === 1) leaves++;
  if (leaves / cells < p.deadEndTarget - 0.01) {
    const pathCells: number[] = [];
    const maxIter = cells * 8;
    for (let iter = 0; iter < maxIter && leaves / cells < p.deadEndTarget; iter++) {
      const k = Math.floor(rng.next() * wallTiles.length);
      if (grid[wallTiles[k]] !== CELL.WALL) continue;
      const a = wallA[k];
      const b = wallB[k];
      if (deg[a] < 2 || deg[b] < 2) continue;
      cellBfs([a], b);
      if (parent[b] === -2) continue;
      pathCells.length = 0;
      for (let c = b; c !== -1; c = parent[c]) pathCells.push(c);
      // remove the cycle edge that turns the most degree-2 cells into dead ends
      let bestGain = 0;
      let bestCount = 0;
      let bestIdx = -1;
      for (let i = 0; i + 1 < pathCells.length; i++) {
        const u = pathCells[i];
        const v = pathCells[i + 1];
        const du = deg[u] + (u === a || u === b ? 1 : 0);
        const dv = deg[v] + (v === a || v === b ? 1 : 0);
        const gain = (du === 2 ? 1 : 0) + (dv === 2 ? 1 : 0);
        if (gain > bestGain) {
          bestGain = gain;
          bestIdx = i;
          bestCount = 1;
        } else if (gain === bestGain && gain > 0) {
          bestCount++;
          if (rng.next() * bestCount < 1) bestIdx = i;
        }
      }
      if (bestGain === 0 || bestIdx < 0) continue;
      const u = pathCells[bestIdx];
      const v = pathCells[bestIdx + 1];
      grid[wallTiles[k]] = CELL.FLOOR;
      deg[a]++;
      deg[b]++;
      grid[wallBetween(u, v)] = CELL.WALL;
      deg[u]--;
      deg[v]--;
      leaves += bestGain;
    }
  }

  /* 3. loops (anti wall-follower): knock down walls between two non-dead-end
   *    cells. Loops that would shortcut the solution path are skipped so the
   *    path length window is respected while alternative routes appear. */
  if (p.loopRatio > 0) {
    const sol = solutionCells();
    const attach = new Int32Array(cells);
    cellBfs(sol, -1);
    // propagate attach index (position along the solution) down every branch
    for (let i = 0; i < sol.length; i++) attach[sol[i]] = i;
    for (let qi = 0; qi < cells; qi++) {
      const c = queue[qi];
      if (parent[c] >= 0) attach[c] = attach[parent[c]];
    }
    const depth = Int32Array.from(dist);
    const candidates: number[] = [];
    let closed = 0;
    for (let k = 0; k < wallTiles.length; k++) {
      if (grid[wallTiles[k]] !== CELL.WALL) continue;
      closed++;
      const a = wallA[k];
      const b = wallB[k];
      if (deg[a] < 2 || deg[b] < 2) continue;
      if (depth[a] + depth[b] + 1 < Math.abs(attach[a] - attach[b])) continue;
      candidates.push(k);
    }
    rng.shuffle(candidates);
    let toOpen = Math.round(closed * p.loopRatio);
    for (let i = 0; i < candidates.length && toOpen > 0; i++) {
      const k = candidates[i];
      if (deg[wallA[k]] < 2 || deg[wallB[k]] < 2) continue;
      grid[wallTiles[k]] = CELL.FLOOR;
      deg[wallA[k]]++;
      deg[wallB[k]]++;
      toOpen--;
    }
  }

  const path = bfsShortestPath(grid, W, H, entrance, exit);
  if (!path) return null;
  return { grid, path, deadEndRatio: computeDeadEndRatio(grid, W, H) };
}

function placeInterference(
  grid: Uint8Array,
  W: number,
  H: number,
  difficulty: Difficulty,
  p: DifficultyParams,
  rng: Rng,
  path: Point[],
  entrance: Point,
  exit: Point,
): void {
  const count = rng.int(p.interferenceMin, p.interferenceMax);
  if (count <= 0 || p.interferenceTypes.length === 0) return;

  const types: CellValue[] = [];
  if (difficulty === 'hard') {
    types.push(CELL.FAKE_WALL, CELL.RIFT, CELL.MIST);
  }
  while (types.length < count) types.push(rng.pick(p.interferenceTypes));
  types.length = count;
  rng.shuffle(types);

  const onPath = new Uint8Array(W * H);
  for (const pt of path) onPath[pt.y * W + pt.x] = 1;
  const used = new Uint8Array(W * H);
  const markUsed = (i: number) => {
    const x = i % W;
    const y = (i - x) / W;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < W && ny < H) used[ny * W + nx] = 1;
      }
    }
  };
  const farFromEnds = (x: number, y: number) =>
    Math.abs(x - entrance.x) + Math.abs(y - entrance.y) >= 3 && Math.abs(x - exit.x) + Math.abs(y - exit.y) >= 3;

  for (const t of types) {
    if (t === CELL.FAKE_WALL) {
      // Prefer "doorway" walls (between two maze cells) right next to the solution path:
      // they ghost into a fake opening when lit, then solidify. They stay solid → connectivity untouched.
      const primary: number[] = [];
      const secondary: number[] = [];
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          if (grid[i] !== CELL.WALL || used[i]) continue;
          const horizontalDoor = y % 2 === 1 && x % 2 === 0;
          const verticalDoor = y % 2 === 0 && x % 2 === 1;
          const nearPath = onPath[i - 1] || onPath[i + 1] || onPath[i - W] || onPath[i + W];
          const nearFloor =
            isWalkable(grid[i - 1] as CellValue) ||
            isWalkable(grid[i + 1] as CellValue) ||
            isWalkable(grid[i - W] as CellValue) ||
            isWalkable(grid[i + W] as CellValue);
          if ((horizontalDoor || verticalDoor) && nearPath) primary.push(i);
          else if (nearFloor) secondary.push(i);
        }
      }
      const pool = primary.length > 0 ? primary : secondary;
      if (pool.length === 0) continue;
      const i = rng.pick(pool);
      grid[i] = CELL.FAKE_WALL;
      markUsed(i);
    } else {
      const pathPool: number[] = [];
      const anyPool: number[] = [];
      for (let y = 1; y < H - 1; y++) {
        for (let x = 1; x < W - 1; x++) {
          const i = y * W + x;
          if (grid[i] !== CELL.FLOOR || used[i] || !farFromEnds(x, y)) continue;
          anyPool.push(i);
          if (onPath[i]) pathPool.push(i);
        }
      }
      const pool = pathPool.length > 0 && rng.chance(0.6) ? pathPool : anyPool;
      if (pool.length === 0) continue;
      const i = rng.pick(pool);
      grid[i] = t;
      markUsed(i);
    }
  }
}

export interface GeneratedMaze {
  grid: Uint8Array;
  width: number;
  height: number;
  entrance: Point;
  exit: Point;
  path: Point[];
  shortestPathLength: number;
  deadEndRatio: number;
}

/** Generates a single validated maze for the given difficulty. */
export function generateMaze(seed: number, difficulty: Difficulty): GeneratedMaze {
  const p = DIFFICULTY_PARAMS[difficulty];
  const W = p.size;
  const H = p.size;
  const rng = createRng(seed);
  const entrance: Point = { x: middleOddX(W, rng), y: H - 2 };
  const exit: Point = { x: middleOddX(W, rng), y: 1 };

  let best: MazeCandidate | null = null;
  let bestScore = Infinity;
  let bestPathOk = false;
  const range = p.pathMax - p.pathMin;
  for (let attempt = 0; attempt < MAX_ATTEMPTS * 3; attempt++) {
    const cand = buildMaze(rng, p, entrance, exit);
    if (!cand) continue; // BFS failed → regenerate
    const steps = cand.path.length - 1;
    const pathPenalty =
      steps < p.pathMin ? (p.pathMin - steps) / range : steps > p.pathMax ? (steps - p.pathMax) / range : 0;
    const deadPenalty = Math.abs(cand.deadEndRatio - p.deadEndTarget);
    const score = pathPenalty * 4 + deadPenalty;
    if (score < bestScore) {
      best = cand;
      bestScore = score;
      bestPathOk = pathPenalty === 0;
    }
    if (pathPenalty === 0 && deadPenalty <= 0.05) break;
    // after the normal budget, only keep trying while the path window is still missed
    if (attempt >= MAX_ATTEMPTS - 1 && bestPathOk) break;
  }
  if (!best) throw new Error('generateMaze: failed to build a connected maze');

  placeInterference(best.grid, W, H, difficulty, p, rng, best.path, entrance, exit);
  const finalPath = bfsShortestPath(best.grid, W, H, entrance, exit);
  if (!finalPath) throw new Error('generateMaze: connectivity lost after interference placement');

  return {
    grid: best.grid,
    width: W,
    height: H,
    entrance,
    exit,
    path: finalPath,
    shortestPathLength: finalPath.length - 1,
    deadEndRatio: best.deadEndRatio,
  };
}

export interface GenerateRunOptions {
  /** -1..1 fate bias (used by seeded pioneers); 0 = PRD baseline */
  difficultyBias?: number;
}

/** Deterministically generates every level of a run in one go (PRD 5.2). */
export function generateRunLevels(
  seed: number,
  totalLevels: number = 80,
  options: GenerateRunOptions = {},
): LevelData[] {
  const total = Math.max(1, Math.floor(totalLevels));
  const difficulties = assignDifficulties(seed, total, options.difficultyBias ?? 0);
  const levels: LevelData[] = [];
  for (let index = 1; index <= total; index++) {
    const difficulty = difficulties[index - 1];
    const maze = generateMaze(hashSeed(seed, index, 0x5eed), difficulty);
    levels.push({
      index,
      stageIndex: stageIndexFor(index, total),
      difficulty,
      width: maze.width,
      height: maze.height,
      mapRLE: encodeRLE(maze.grid),
      entrance: maze.entrance,
      exit: maze.exit,
      shortestPathLength: maze.shortestPathLength,
      enterCount: 0,
      elapsedMs: 0,
      stepCount: 0,
      backtrackCount: 0,
      firstEnteredAt: null,
      clearedAt: null,
      trail: [],
    });
  }
  return levels;
}
