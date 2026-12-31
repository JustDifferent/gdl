import {
  GAME_CONSTANTS,
  type CompactReplayLevel,
  type FootprintRecord,
  type LeaderboardEntry,
  type MetaState,
  type RunRecord,
} from '../types/game';
import { verifyAndSignRun } from './antiCheat';
import { getSeededPioneers } from './pioneers';
import { generateId } from './prng';

/* ================================================================== */
/*  Footprint memory decay (PRD 5.6)                                   */
/* ================================================================== */

/** 0.30 × 0.5^(Δt / 24h); returns 0 once it fades below 0.05 (forgotten). */
export function computeFootprintOpacity(lastVisit: number, now: number = Date.now()): number {
  const dt = Math.max(0, now - lastVisit);
  const opacity =
    GAME_CONSTANTS.FOOTPRINT_INITIAL_OPACITY * Math.pow(0.5, dt / GAME_CONSTANTS.FOOTPRINT_HALF_LIFE_MS);
  return opacity < GAME_CONSTANTS.FOOTPRINT_FORGET_OPACITY ? 0 : opacity;
}

/** Drops forgotten cells (< 0.05), dedupes by cell (latest wins) and keeps the 2000 most recent. */
export function pruneFootprints(records: FootprintRecord[], now: number = Date.now()): FootprintRecord[] {
  const latest = new Map<string, FootprintRecord>();
  for (const r of records) {
    if (!r || !Number.isFinite(r.lastVisit)) continue;
    if (computeFootprintOpacity(r.lastVisit, now) <= 0) continue;
    const key = `${r.x},${r.y}`;
    const prev = latest.get(key);
    if (!prev || prev.lastVisit < r.lastVisit) latest.set(key, { x: r.x, y: r.y, lastVisit: r.lastVisit });
  }
  const out = Array.from(latest.values());
  out.sort((a, b) => b.lastVisit - a.lastVisit);
  if (out.length > GAME_CONSTANTS.FOOTPRINT_MAX_PER_LEVEL) out.length = GAME_CONSTANTS.FOOTPRINT_MAX_PER_LEVEL;
  return out;
}

/* ================================================================== */
/*  Key-value persistence: IndexedDB → LocalStorage → memory           */
/* ================================================================== */

const DB_NAME = 'dark-maze';
const DB_VERSION = 1;
const STORE = 'kv';
const LS_PREFIX = 'dark-maze:';

/** Keys under this prefix simulate the server (PRD 7.1: uploaded runs survive a reinstall). */
const SERVER_PREFIX = 'server:';

const KEY_META = 'meta';
const KEY_CURRENT_RUN = 'currentRun';
const KEY_COMPLETED = 'completedRuns';
const KEY_SERVER_BOARD = `${SERVER_PREFIX}leaderboard`;
const footprintKey = (runId: string, levelIndex: number) => `fp:${runId}:${levelIndex}`;

interface KvBackend {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  del(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

function idbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function openIndexedDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        resolve(null);
        return;
      }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      const timer = setTimeout(() => resolve(null), 3000);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
      };
      req.onsuccess = () => {
        clearTimeout(timer);
        const db = req.result;
        db.onversionchange = () => db.close();
        resolve(db);
      };
      req.onerror = () => {
        clearTimeout(timer);
        resolve(null);
      };
      req.onblocked = () => {
        clearTimeout(timer);
        resolve(null);
      };
    } catch {
      resolve(null);
    }
  });
}

function createIdbBackend(db: IDBDatabase): KvBackend {
  const store = (mode: IDBTransactionMode) => db.transaction(STORE, mode).objectStore(STORE);
  return {
    async get<T>(key: string) {
      return (await idbRequest(store('readonly').get(key))) as T | undefined;
    },
    async set(key, value) {
      await idbRequest(store('readwrite').put(value, key));
    },
    async del(key) {
      await idbRequest(store('readwrite').delete(key));
    },
    async keys() {
      const ks = await idbRequest(store('readonly').getAllKeys());
      return ks.map((k) => String(k));
    },
  };
}

const memory = new Map<string, string>();

function localStorageAvailable(): boolean {
  try {
    if (typeof localStorage === 'undefined' || !localStorage) return false;
    const probe = `${LS_PREFIX}__probe__`;
    localStorage.setItem(probe, '1');
    localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

/** LocalStorage (JSON) with transparent in-memory fallback (private mode / quota). */
function createLocalBackend(): KvBackend {
  const useLs = localStorageAvailable();
  const read = (key: string): string | null => {
    if (useLs) {
      try {
        return localStorage.getItem(LS_PREFIX + key);
      } catch {
        /* fall through */
      }
    }
    return memory.get(key) ?? null;
  };
  return {
    async get<T>(key: string) {
      const raw = read(key);
      if (raw == null) return undefined;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return undefined;
      }
    },
    async set(key, value) {
      const raw = JSON.stringify(value);
      if (useLs) {
        try {
          localStorage.setItem(LS_PREFIX + key, raw);
          memory.delete(key);
          return;
        } catch {
          /* quota exceeded → memory */
        }
      }
      memory.set(key, raw);
    },
    async del(key) {
      if (useLs) {
        try {
          localStorage.removeItem(LS_PREFIX + key);
        } catch {
          /* ignore */
        }
      }
      memory.delete(key);
    },
    async keys() {
      const out = new Set<string>(memory.keys());
      if (useLs) {
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith(LS_PREFIX)) out.add(k.slice(LS_PREFIX.length));
          }
        } catch {
          /* ignore */
        }
      }
      return Array.from(out);
    },
  };
}

let backendPromise: Promise<KvBackend> | null = null;
let localBackend: KvBackend | null = null;

function getLocalBackend(): KvBackend {
  if (!localBackend) localBackend = createLocalBackend();
  return localBackend;
}

function getBackend(): Promise<KvBackend> {
  if (!backendPromise) {
    backendPromise = openIndexedDb().then((db) => (db ? createIdbBackend(db) : getLocalBackend()));
  }
  return backendPromise;
}

/** Runs an op on the primary backend; on IndexedDB failure degrades to LocalStorage. */
async function withBackend<T>(op: (b: KvBackend) => Promise<T>): Promise<T> {
  const primary = await getBackend();
  try {
    return await op(primary);
  } catch (err) {
    const fallback = getLocalBackend();
    if (primary === fallback) throw err;
    console.warn('[storage] IndexedDB operation failed, degrading to LocalStorage', err);
    backendPromise = Promise.resolve(fallback);
    return op(fallback);
  }
}

const kvGet = <T>(key: string) => withBackend((b) => b.get<T>(key));
const kvSet = (key: string, value: unknown) => withBackend((b) => b.set(key, value));
const kvDel = (key: string) => withBackend((b) => b.del(key));
const kvKeys = () => withBackend((b) => b.keys());

/** Serialises writes so read-modify-write sequences never interleave. */
let writeChain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = writeChain.then(fn, fn);
  writeChain = next.catch(() => undefined);
  return next;
}

/* ================================================================== */
/*  Meta                                                               */
/* ================================================================== */

function defaultMeta(): MetaState {
  return {
    playerId: generateId('player'),
    reincarnationCount: 0,
    soundEnabled: true,
    captionsEnabled: false,
    totalLevelsConfig: GAME_CONSTANTS.DEFAULT_TOTAL_LEVELS,
    achievements: [],
    completedRunIds: [],
  };
}

function normalizeMeta(raw: Partial<MetaState> | undefined): MetaState {
  const base = defaultMeta();
  if (!raw || typeof raw !== 'object') return base;
  const cfg = raw.totalLevelsConfig;
  return {
    playerId: typeof raw.playerId === 'string' && raw.playerId ? raw.playerId : base.playerId,
    reincarnationCount: Number.isFinite(raw.reincarnationCount) ? Math.max(0, Math.floor(raw.reincarnationCount!)) : 0,
    soundEnabled: typeof raw.soundEnabled === 'boolean' ? raw.soundEnabled : base.soundEnabled,
    captionsEnabled: typeof raw.captionsEnabled === 'boolean' ? raw.captionsEnabled : base.captionsEnabled,
    totalLevelsConfig: cfg === 60 || cfg === 80 || cfg === 100 ? cfg : base.totalLevelsConfig,
    achievements: Array.isArray(raw.achievements) ? raw.achievements : [],
    completedRunIds: Array.isArray(raw.completedRunIds) ? raw.completedRunIds : [],
  };
}

/** Loads meta; on first launch creates (and persists) a fresh playerId. */
export function loadMeta(): Promise<MetaState> {
  return serial(async () => {
    const raw = await kvGet<Partial<MetaState>>(KEY_META);
    const meta = normalizeMeta(raw);
    if (!raw || raw.playerId !== meta.playerId) await kvSet(KEY_META, meta);
    return meta;
  });
}

export function saveMeta(meta: MetaState): Promise<void> {
  return serial(() => kvSet(KEY_META, normalizeMeta(meta)));
}

/* ================================================================== */
/*  Current run                                                        */
/* ================================================================== */

export async function loadCurrentRun(): Promise<RunRecord | null> {
  const run = await kvGet<RunRecord>(KEY_CURRENT_RUN);
  return run && typeof run === 'object' && Array.isArray(run.levels) ? run : null;
}

export function saveCurrentRun(run: RunRecord): Promise<void> {
  return serial(() => kvSet(KEY_CURRENT_RUN, run));
}

export function clearCurrentRun(): Promise<void> {
  return serial(() => kvDel(KEY_CURRENT_RUN));
}

/* ================================================================== */
/*  Footprints (fog memory), per run + level                           */
/* ================================================================== */

export async function loadFootprints(runId: string, levelIndex: number): Promise<FootprintRecord[]> {
  const records = await kvGet<FootprintRecord[]>(footprintKey(runId, levelIndex));
  return Array.isArray(records) ? pruneFootprints(records) : [];
}

export function saveFootprints(runId: string, levelIndex: number, records: FootprintRecord[]): Promise<void> {
  return serial(() => kvSet(footprintKey(runId, levelIndex), pruneFootprints(records)));
}

export function clearLevelFootprints(runId: string, levelIndex: number): Promise<void> {
  return serial(() => kvDel(footprintKey(runId, levelIndex)));
}

/** Removes every footprint record of a run (e.g. on reincarnation). */
export function clearRunFootprints(runId: string): Promise<void> {
  return serial(async () => {
    const prefix = `fp:${runId}:`;
    for (const k of await kvKeys()) if (k.startsWith(prefix)) await kvDel(k);
  });
}

/* ================================================================== */
/*  Completed runs & leaderboard                                       */
/* ================================================================== */

interface ServerBoardRecord {
  entry: LeaderboardEntry;
  signature: string;
}

function compareBoard(a: LeaderboardEntry, b: LeaderboardEntry): number {
  return a.totalMs - b.totalMs || a.uploadedAt - b.uploadedAt;
}

/** Converts a cleared run into its upload / replay representation. */
export function runToLeaderboardEntry(run: RunRecord, uploadedAt: number = Date.now()): LeaderboardEntry {
  const levels: CompactReplayLevel[] = run.levels.map((lv) => ({
    index: lv.index,
    difficulty: lv.difficulty,
    width: lv.width,
    height: lv.height,
    mapRLE: lv.mapRLE,
    entrance: { x: lv.entrance.x, y: lv.entrance.y },
    exit: { x: lv.exit.x, y: lv.exit.y },
    shortestPathLength: lv.shortestPathLength,
    enterCount: lv.enterCount,
    elapsedMs: lv.elapsedMs,
    stepCount: lv.stepCount,
    trail: lv.trail.map((s) => ({ x: s.x, y: s.y, ts: s.ts })),
  }));
  return {
    runId: run.runId,
    playerId: run.playerId,
    name: run.name,
    totalMs: run.totalMs,
    reincarnationCount: run.reincarnationIndex,
    clearedAt: run.clearedAt ?? uploadedAt,
    uploadedAt,
    isPublic: run.isPublic,
    isLocalPlayer: true,
    totalLevels: run.totalLevels,
    difficulties: run.levels.map((l) => l.difficulty),
    levels,
  };
}

async function readCompleted(): Promise<LeaderboardEntry[]> {
  const list = await kvGet<LeaderboardEntry[]>(KEY_COMPLETED);
  return Array.isArray(list) ? list : [];
}

async function readServerBoard(): Promise<ServerBoardRecord[]> {
  const list = await kvGet<ServerBoardRecord[]>(KEY_SERVER_BOARD);
  return Array.isArray(list) ? list.filter((r) => r && r.entry) : [];
}

async function currentPlayerId(): Promise<string | null> {
  const raw = await kvGet<Partial<MetaState>>(KEY_META);
  return raw && typeof raw.playerId === 'string' ? raw.playerId : null;
}

/** Pioneers + public uploaded records, sorted by totalMs asc, then uploadedAt asc. */
export async function loadLeaderboard(): Promise<LeaderboardEntry[]> {
  const [server, playerId] = await Promise.all([readServerBoard(), currentPlayerId()]);
  const out: LeaderboardEntry[] = getSeededPioneers();
  for (const rec of server) {
    if (!rec.entry.isPublic) continue;
    out.push({ ...rec.entry, isLocalPlayer: playerId != null && rec.entry.playerId === playerId });
  }
  return out.sort(compareBoard);
}

/** Every run this device cleared (private ones included), newest first. For the "回看" page. */
export async function loadCompletedRuns(): Promise<LeaderboardEntry[]> {
  const list = await readCompleted();
  return list.map((e) => ({ ...e, isLocalPlayer: true })).sort((a, b) => b.clearedAt - a.clearedAt);
}

/**
 * Verifies (PRD 8.3) and stores a cleared run in both the local completed list
 * and the (simulated) server leaderboard. Anomalies are silently rejected.
 * Note: does not touch MetaState – callers update completedRunIds/achievements.
 */
export async function submitClearedRun(run: RunRecord): Promise<{ accepted: boolean; entry?: LeaderboardEntry }> {
  const result = await verifyAndSignRun(run);
  if (!result.valid) {
    if (typeof console !== 'undefined') console.debug('[storage] run rejected');
    return { accepted: false };
  }
  const entry = runToLeaderboardEntry(run, Date.now());
  await serial(async () => {
    const completed = (await readCompleted()).filter((e) => e.runId !== entry.runId);
    completed.push(entry);
    await kvSet(KEY_COMPLETED, completed);
    const server = (await readServerBoard()).filter((r) => r.entry.runId !== entry.runId);
    server.push({ entry: { ...entry, isLocalPlayer: undefined }, signature: result.signature });
    await kvSet(KEY_SERVER_BOARD, server);
  });
  return { accepted: true, entry };
}

/** Toggles public visibility of one of the player's records (achievements are unaffected). */
export function updateRunVisibility(runId: string, isPublic: boolean): Promise<void> {
  return serial(async () => {
    const completed = await readCompleted();
    let changed = false;
    for (const e of completed) {
      if (e.runId === runId && e.isPublic !== isPublic) {
        e.isPublic = isPublic;
        changed = true;
      }
    }
    if (changed) await kvSet(KEY_COMPLETED, completed);

    const server = await readServerBoard();
    let serverChanged = false;
    for (const r of server) {
      if (r.entry.runId === runId && r.entry.isPublic !== isPublic) {
        r.entry.isPublic = isPublic;
        serverChanged = true;
      }
    }
    if (serverChanged) await kvSet(KEY_SERVER_BOARD, server);

    const current = await kvGet<RunRecord>(KEY_CURRENT_RUN);
    if (current && current.runId === runId && current.isPublic !== isPublic) {
      current.isPublic = isPublic;
      await kvSet(KEY_CURRENT_RUN, current);
    }
  });
}

/**
 * Wipes all local data (equivalent to uninstall/reinstall). Records already
 * "uploaded" to the simulated server stay on the leaderboard (PRD 7.1).
 */
export function resetAllLocalData(): Promise<void> {
  return serial(async () => {
    const keys = new Set<string>([...(await kvKeys()), ...(await getLocalBackend().keys())]);
    for (const k of keys) {
      if (k.startsWith(SERVER_PREFIX)) continue;
      await kvDel(k);
      await getLocalBackend().del(k);
    }
  });
}
