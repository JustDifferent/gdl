export type Difficulty = 'easy' | 'normal' | 'hard';

/**
 * 0 = floor (walkable)
 * 1 = wall (solid)
 * 2 = rift (walkable; triggers -1 vision range for 5s, stacks up to 2 on hard)
 * 3 = mist (walkable; triggers local screen blur for 2s)
 * 4 = fakeWall (solid wall; visually ghosts/fades briefly when illuminated, then solidifies)
 */
export type CellValue = 0 | 1 | 2 | 3 | 4;

export const CELL = {
  FLOOR: 0 as CellValue,
  WALL: 1 as CellValue,
  RIFT: 2 as CellValue,
  MIST: 3 as CellValue,
  FAKE_WALL: 4 as CellValue,
} as const;

export interface Point {
  x: number;
  y: number;
}

export type Direction = 'up' | 'down' | 'left' | 'right';

export interface TrailStep {
  x: number;
  y: number;
  /** Elapsed milliseconds within the level when this step occurred */
  ts: number;
}

export interface FootprintRecord {
  x: number;
  y: number;
  /** Real epoch timestamp (Date.now()) for 24h half-life decay */
  lastVisit: number;
}

export interface LevelData {
  /** 1-based level number (1..totalLevels) */
  index: number;
  /** 0..7 life stage index (internal only, never shown directly as chapter title) */
  stageIndex: number;
  difficulty: Difficulty;
  width: number;
  height: number;
  /** Run-length encoded flattened grid (length width * height) */
  mapRLE: string;
  entrance: Point;
  exit: Point;
  shortestPathLength: number;
  enterCount: number;
  elapsedMs: number;
  stepCount: number;
  backtrackCount: number;
  firstEnteredAt: number | null;
  clearedAt: number | null;
  trail: TrailStep[];
}

export type UploadState = 'none' | 'pending' | 'uploaded' | 'rejected';

export interface RunRecord {
  runId: string;
  playerId: string;
  name: string;
  seed: number;
  totalLevels: number;
  /** 1-based index of the active level */
  currentLevelIndex: number;
  /** Reincarnation count when this run started (0 = first life) */
  reincarnationIndex: number;
  startedAt: number;
  clearedAt: number | null;
  totalMs: number;
  isCleared: boolean;
  hasSeenOpening: boolean;
  usedIntervalIds: string[];
  endingQuestionIds: string[];
  uploadState: UploadState;
  isPublic: boolean;
  levels: LevelData[];
}

export type AchievementId =
  | 'glimmer_finale'
  | 'reincarnator_1'
  | 'reincarnator_2'
  | 'reincarnator_3'
  | 'fated_one'
  | 'unyielding';

export interface AchievementDef {
  id: AchievementId;
  name: string;
  category: 'rare' | 'tier' | 'hidden';
  description: string;
}

export interface AchievementUnlock {
  id: AchievementId;
  unlockedAt: number;
}

export interface MetaState {
  playerId: string;
  reincarnationCount: number;
  soundEnabled: boolean;
  captionsEnabled: boolean;
  totalLevelsConfig: 60 | 80 | 100;
  achievements: AchievementUnlock[];
  completedRunIds: string[];
}

export interface CompactReplayLevel {
  index: number;
  difficulty: Difficulty;
  width: number;
  height: number;
  mapRLE: string;
  entrance: Point;
  exit: Point;
  shortestPathLength: number;
  enterCount: number;
  elapsedMs: number;
  stepCount: number;
  trail: TrailStep[];
}

export interface LeaderboardEntry {
  runId: string;
  playerId: string;
  name: string;
  totalMs: number;
  reincarnationCount: number;
  clearedAt: number;
  uploadedAt: number;
  isPublic: boolean;
  isLocalPlayer?: boolean;
  totalLevels: number;
  difficulties: Difficulty[];
  levels: CompactReplayLevel[];
}

export interface GlobalEventMessage {
  id: string;
  type: 'clear' | 'reincarnate';
  text: string;
  ts: number;
  isSelf?: boolean;
}

export interface NarrativeEntry {
  id: string;
  text: string;
  audio?: string;
}

export interface NarrativeConfig {
  openings: NarrativeEntry[];
  intervals: NarrativeEntry[];
  /** 10 groups (group1..group10), each containing 30 questions = 300 total */
  endings: Record<string, NarrativeEntry[]>;
  events: {
    clear: NarrativeEntry[];
    reincarnate: NarrativeEntry[];
  };
}

export interface AntiCheatResult {
  valid: boolean;
  signature: string;
  reason?: string;
}

export interface DebuffState {
  riftStacks: number;
  riftUntil: number;
  mistUntil: number;
  darkBacktrackFlashAt: number;
}

export type AppScreen =
  | 'menu'
  | 'naming'
  | 'opening_op'
  | 'playing'
  | 'interval_op'
  | 'ending_op'
  | 'leaderboard'
  | 'archive'
  | 'about';

export const GAME_CONSTANTS = {
  DEFAULT_TOTAL_LEVELS: 80,
  MAX_REINCARNATIONS: 10,
  BASE_VISION_RANGE: 3,
  MIN_VISION_RANGE: 1,
  LIGHT_DIFFUSE_MS: 150,
  FOOTPRINT_INITIAL_OPACITY: 0.3,
  FOOTPRINT_FORGET_OPACITY: 0.05,
  FOOTPRINT_HALF_LIFE_MS: 24 * 60 * 60 * 1000,
  FOOTPRINT_MAX_PER_LEVEL: 2000,
  RIFT_DURATION_MS: 5000,
  RIFT_MAX_STACKS_HARD: 2,
  RIFT_MAX_STACKS_NORMAL: 1,
  MIST_DURATION_MS: 2000,
  FAKE_WALL_FADE_MS: 2600,
  DARK_BACKTRACK_IDLE_MS: 20000,
  MIN_STEP_DURATION_MS: 45,
  INTERVAL_OP_EVERY: 3,
} as const;
