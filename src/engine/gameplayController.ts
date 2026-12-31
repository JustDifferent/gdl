/**
 * 暗夜迷宫 — 关卡玩法控制器
 *
 * 负责输入、移动判定、统计、debuff、黑雾记忆、黑暗回溯与过关流程。
 * 注意：`options.level` 会被就地修改（enterCount / stepCount / trail / elapsedMs …），
 * 同一个对象引用会通过 onProgressSave / onLevelCleared 回传。
 *
 * 时间基准：渲染与 debuff 使用 performance.now()；统计使用前台累计时间。
 */
import { CELL, GAME_CONSTANTS } from '../types/game';
import type { DebuffState, Direction, FootprintRecord, LevelData } from '../types/game';
import { decodeRLE, isWalkable } from '../core/rle';
import { pruneFootprints } from '../core/storage';
import { MazeRenderer } from './mazeCanvas';
import type { SoundEngine } from './audio';

export interface GameplayCallbacks {
  onHudUpdate(info: { levelIndex: number; totalLevels: number; enterCount: number }): void;
  onProgressSave(level: LevelData, footprints: FootprintRecord[]): void;
  onLevelCleared(level: LevelData): void;
  onRequestExit(): void;
}

export interface GameplayStartOptions {
  level: LevelData;
  totalLevels: number;
  initialFootprints: FootprintRecord[];
  sound: SoundEngine;
  callbacks: GameplayCallbacks;
}

const STEP_ANIM_MS = 112;
const KEY_REPEAT_DELAY_MS = 230;
const KEY_REPEAT_INTERVAL_MS = 125;
const SWIPE_MIN_PX = 22;
const TAP_MAX_PX = 12;
const TAP_MAX_MS = 600;
const SAVE_MIN_INTERVAL_MS = 2500;
const CLEAR_GLOW_PAUSE_MS = 450;
const CLEAR_FADE_MS = 1100;
const IDLE_DIM_START_MS = 8000;

const KEY_DIR: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  w: 'up',
  W: 'up',
  s: 'down',
  S: 'down',
  a: 'left',
  A: 'left',
  d: 'right',
  D: 'right',
};

const DELTA: Record<Direction, { dx: number; dy: number }> = {
  up: { dx: 0, dy: -1 },
  down: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
  right: { dx: 1, dy: 0 },
};

export class GameplayController {
  private container: HTMLElement | null = null;
  private host: HTMLDivElement | null = null;
  private renderer: MazeRenderer | null = null;
  private opts: GameplayStartOptions | null = null;
  private level: LevelData | null = null;
  private grid: Uint8Array = new Uint8Array(0);

  private x = 0;
  private y = 0;
  private prevX = -1;
  private prevY = -1;
  private cleared = false;
  private destroyed = false;

  // 前台计时
  private baseElapsed = 0;
  private resumedAt = 0;
  private running = false;
  private idleSince = 0;

  // 足迹
  private footprints = new Map<number, FootprintRecord>();

  // debuff
  private riftExpiries: number[] = [];
  private debuff: DebuffState = { riftStacks: 0, riftUntil: 0, mistUntil: 0, darkBacktrackFlashAt: 0 };

  // 保存
  private dirty = false;
  private lastSaveAt = 0;
  private tickTimer: number | null = null;

  // 输入
  private lastMoveAt = 0;
  private heldKeys: string[] = [];
  private repeatTimer: number | null = null;
  private pointerStart: { x: number; y: number; t: number; id: number } | null = null;
  private fadeRaf = 0;
  private clearTimer: number | null = null;

  start(container: HTMLElement, options: GameplayStartOptions): void {
    if (this.opts) this.destroy();
    this.destroyed = false;
    this.cleared = false;
    this.opts = options;
    this.container = container;
    const level = options.level;
    this.level = level;
    this.grid = decodeRLE(level.mapRLE, level.width * level.height);

    // 宿主层
    if (getComputedStyle(container).position === 'static') container.style.position = 'relative';
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;inset:0;overflow:hidden;background:#0B0B0C;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-tap-highlight-color:transparent;';
    container.appendChild(host);
    this.host = host;

    // 统计：进入关卡
    level.enterCount += 1;
    if (level.firstEnteredAt === null || level.firstEnteredAt === undefined) level.firstEnteredAt = Date.now();
    level.clearedAt = null;
    this.baseElapsed = level.elapsedMs || 0;

    // 起点：恢复上次位置，否则入口
    if (!Array.isArray(level.trail)) level.trail = [];
    let sx = level.entrance.x;
    let sy = level.entrance.y;
    const trail = level.trail;
    if (trail.length === 0) {
      trail.push({ x: sx, y: sy, ts: this.baseElapsed });
    } else {
      const last = trail[trail.length - 1];
      if (this.inBounds(last.x, last.y) && isWalkable(this.cellAt(last.x, last.y))) {
        sx = last.x;
        sy = last.y;
        if (trail.length > 1) {
          this.prevX = trail[trail.length - 2].x;
          this.prevY = trail[trail.length - 2].y;
        }
      }
    }
    this.x = sx;
    this.y = sy;

    // 足迹（过滤遗忘、限制范围）
    const pruned = pruneFootprints(options.initialFootprints ?? [], Date.now());
    for (const f of pruned) {
      if (this.inBounds(f.x, f.y)) this.footprints.set(f.y * level.width + f.x, { x: f.x, y: f.y, lastVisit: f.lastVisit });
    }
    this.touchFootprint(sx, sy);

    // 渲染器
    const renderer = new MazeRenderer();
    renderer.mount(host);
    renderer.setLevel(level, this.grid);
    renderer.setFootprints(Array.from(this.footprints.values()));
    renderer.setPlayer(sx, sy);
    renderer.setVisionRange(GAME_CONSTANTS.BASE_VISION_RANGE);
    this.renderer = renderer;

    // 计时
    this.running = document.visibilityState !== 'hidden';
    this.resumedAt = performance.now();
    this.idleSince = this.elapsed();
    this.lastSaveAt = performance.now();

    this.bindInput();
    options.sound.unlock();
    options.callbacks.onHudUpdate({ levelIndex: level.index, totalLevels: options.totalLevels, enterCount: level.enterCount });
    this.dirty = true;
    this.tickTimer = window.setInterval(() => this.tick(), 250);
    this.saveProgress(true);
  }

  isCleared(): boolean {
    return this.cleared;
  }

  destroy(): void {
    if (this.destroyed && !this.opts) return;
    const hadOpts = this.opts;
    if (hadOpts && this.level && !this.cleared && this.dirty) this.saveProgress(true);
    this.destroyed = true;
    this.syncElapsed();
    this.running = false;
    this.unbindInput();
    if (this.tickTimer !== null) window.clearInterval(this.tickTimer);
    this.tickTimer = null;
    if (this.clearTimer !== null) window.clearTimeout(this.clearTimer);
    this.clearTimer = null;
    cancelAnimationFrame(this.fadeRaf);
    this.renderer?.destroy();
    this.renderer = null;
    this.host?.remove();
    this.host = null;
    this.container = null;
    this.opts = null;
    this.level = null;
    this.footprints.clear();
    this.riftExpiries = [];
  }

  /** 外部 / 内部共用：尝试朝某方向移动一格 */
  move(dir: Direction): void {
    const level = this.level;
    const opts = this.opts;
    const renderer = this.renderer;
    if (!level || !opts || !renderer || this.destroyed || this.cleared || !this.running) return;
    const now = performance.now();
    if (now - this.lastMoveAt < GAME_CONSTANTS.MIN_STEP_DURATION_MS) return;
    this.lastMoveAt = now;

    const d = DELTA[dir];
    const nx = this.x + d.dx;
    const ny = this.y + d.dy;

    // 撞墙（含出界与假墙：假墙为实体，不可穿过）
    if (!this.inBounds(nx, ny) || !isWalkable(this.cellAt(nx, ny))) {
      opts.sound.playWallBump();
      renderer.bump(dir);
      return;
    }

    // 折返：立刻退回上一步
    if (nx === this.prevX && ny === this.prevY) level.backtrackCount += 1;
    this.prevX = this.x;
    this.prevY = this.y;
    this.x = nx;
    this.y = ny;
    level.stepCount += 1;
    const ts = this.elapsed();
    level.trail.push({ x: nx, y: ny, ts });
    this.idleSince = ts;
    this.renderer?.setLightLevel(1);

    this.touchFootprint(nx, ny);
    renderer.movePlayer(nx, ny, STEP_ANIM_MS);
    opts.sound.playStep(level.stageIndex);
    this.dirty = true;

    const cell = this.cellAt(nx, ny);
    if (cell === CELL.RIFT) this.triggerRift(now, level.difficulty === 'hard');
    else if (cell === CELL.MIST) this.triggerMist(now);

    if (nx === level.exit.x && ny === level.exit.y) {
      this.handleExit();
      return;
    }
    this.maybeSave(false);
  }

  // ───────────────────────── 内部：状态 ─────────────────────────

  private inBounds(x: number, y: number): boolean {
    const l = this.level;
    return !!l && x >= 0 && y >= 0 && x < l.width && y < l.height;
  }

  private cellAt(x: number, y: number): 0 | 1 | 2 | 3 | 4 {
    const l = this.level!;
    return this.grid[y * l.width + x] as 0 | 1 | 2 | 3 | 4;
  }

  private elapsed(): number {
    return this.baseElapsed + (this.running ? performance.now() - this.resumedAt : 0);
  }

  private syncElapsed(): void {
    if (this.level) this.level.elapsedMs = Math.round(this.elapsed());
  }

  private touchFootprint(x: number, y: number): void {
    const l = this.level;
    if (!l) return;
    const idx = y * l.width + x;
    const rec = { x, y, lastVisit: Date.now() };
    this.footprints.set(idx, rec);
    if (this.footprints.size > GAME_CONSTANTS.FOOTPRINT_MAX_PER_LEVEL) this.trimFootprints();
    this.renderer?.addFootprint(x, y, rec.lastVisit);
  }

  private trimFootprints(): void {
    const max = GAME_CONSTANTS.FOOTPRINT_MAX_PER_LEVEL;
    const sorted = Array.from(this.footprints.entries()).sort((a, b) => b[1].lastVisit - a[1].lastVisit);
    this.footprints = new Map(sorted.slice(0, max));
  }

  private footprintList(): FootprintRecord[] {
    const list = pruneFootprints(Array.from(this.footprints.values()), Date.now());
    return list.length > GAME_CONSTANTS.FOOTPRINT_MAX_PER_LEVEL
      ? list.sort((a, b) => b.lastVisit - a.lastVisit).slice(0, GAME_CONSTANTS.FOOTPRINT_MAX_PER_LEVEL)
      : list;
  }

  // ───────────────────────── 内部：debuff ─────────────────────────

  private activeRiftStacks(now: number): number {
    this.riftExpiries = this.riftExpiries.filter((t) => t > now);
    return this.riftExpiries.length;
  }

  private pushDebuff(): void {
    this.renderer?.setDebuff(this.debuff);
  }

  private applyVision(now: number): void {
    const stacks = this.activeRiftStacks(now);
    const range = Math.max(GAME_CONSTANTS.MIN_VISION_RANGE, GAME_CONSTANTS.BASE_VISION_RANGE - stacks);
    this.renderer?.setVisionRange(range);
    this.debuff.riftStacks = stacks;
    this.debuff.riftUntil = stacks > 0 ? Math.max(...this.riftExpiries) : 0;
    this.pushDebuff();
  }

  private triggerRift(now: number, hard: boolean): void {
    const maxStacks = hard ? GAME_CONSTANTS.RIFT_MAX_STACKS_HARD : GAME_CONSTANTS.RIFT_MAX_STACKS_NORMAL;
    const expiry = now + GAME_CONSTANTS.RIFT_DURATION_MS;
    this.activeRiftStacks(now);
    if (this.riftExpiries.length >= maxStacks) {
      // 层数已满：刷新最早到期的一层
      let minI = 0;
      for (let i = 1; i < this.riftExpiries.length; i++) if (this.riftExpiries[i] < this.riftExpiries[minI]) minI = i;
      this.riftExpiries[minI] = expiry;
    } else {
      this.riftExpiries.push(expiry);
    }
    this.applyVision(now);
    this.opts?.sound.playRiftTrigger();
  }

  private triggerMist(now: number): void {
    this.debuff.mistUntil = now + GAME_CONSTANTS.MIST_DURATION_MS;
    this.pushDebuff();
    this.opts?.sound.playMistTrigger();
  }

  private triggerDarkBacktrack(now: number): void {
    const l = this.level;
    if (!l) return;
    // 清空当前关黑雾记忆（仅保留脚下一格）
    this.footprints.clear();
    this.renderer?.clearMemory(true);
    this.touchFootprint(this.x, this.y);
    this.debuff.darkBacktrackFlashAt = now;
    this.pushDebuff();
    this.opts?.sound.playBacktrackWhisper();
    this.idleSince = this.elapsed();
    this.dirty = true;
    this.saveProgress(true);
  }

  // ───────────────────────── 内部：定时 ─────────────────────────

  private tick(): void {
    if (this.destroyed || !this.level || !this.running || this.cleared) return;
    const now = performance.now();

    // debuff 到期 → 视野平滑恢复
    if (this.riftExpiries.length > 0 && this.riftExpiries.some((t) => t <= now)) this.applyVision(now);

    // 停滞：微光变暗；苦难关超过 20 秒触发黑暗回溯
    const idle = this.elapsed() - this.idleSince;
    const dim = clampN(1 - 0.28 * ((idle - IDLE_DIM_START_MS) / (GAME_CONSTANTS.DARK_BACKTRACK_IDLE_MS - IDLE_DIM_START_MS)), 0.72, 1);
    this.renderer?.setLightLevel(dim);
    if (this.level.difficulty === 'hard' && idle >= GAME_CONSTANTS.DARK_BACKTRACK_IDLE_MS) {
      this.triggerDarkBacktrack(now);
    }

    this.syncElapsed();
    this.maybeSave(false);
  }

  private maybeSave(force: boolean): void {
    if (!this.dirty) return;
    const now = performance.now();
    if (force || now - this.lastSaveAt >= SAVE_MIN_INTERVAL_MS) this.saveProgress(false);
  }

  private saveProgress(_force: boolean): void {
    const level = this.level;
    const opts = this.opts;
    if (!level || !opts) return;
    this.syncElapsed();
    this.dirty = false;
    this.lastSaveAt = performance.now();
    try {
      opts.callbacks.onProgressSave(level, this.footprintList());
    } catch {
      /* 保存失败不应打断游戏 */
    }
  }

  // ───────────────────────── 内部：过关 ─────────────────────────

  private handleExit(): void {
    const level = this.level;
    const opts = this.opts;
    const renderer = this.renderer;
    if (!level || !opts || !renderer) return;
    this.cleared = true;
    this.stopRepeat();
    level.clearedAt = Date.now();
    this.syncElapsed();
    opts.sound.playLevelClear(level.stageIndex);
    renderer.triggerClearGlow();

    this.clearTimer = window.setTimeout(() => {
      this.clearTimer = null;
      const t0 = performance.now();
      const step = (): void => {
        if (this.destroyed || !this.renderer) return;
        const p = (performance.now() - t0) / CLEAR_FADE_MS;
        this.renderer.setFade(1 - clampN(p, 0, 1));
        if (p < 1) {
          this.fadeRaf = requestAnimationFrame(step);
        } else {
          const cb = this.opts?.callbacks;
          const lv = this.level;
          if (cb && lv) cb.onLevelCleared(lv);
        }
      };
      this.fadeRaf = requestAnimationFrame(step);
    }, CLEAR_GLOW_PAUSE_MS);
  }

  // ───────────────────────── 内部：输入 ─────────────────────────

  private bindInput(): void {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.onBlur);
    window.addEventListener('pagehide', this.onPageHide);
    document.addEventListener('visibilitychange', this.onVisibility);
    const h = this.host;
    if (h) {
      h.addEventListener('pointerdown', this.onPointerDown);
      h.addEventListener('pointerup', this.onPointerUp);
      h.addEventListener('pointercancel', this.onPointerCancel);
      h.addEventListener('contextmenu', this.onContextMenu);
    }
  }

  private unbindInput(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.onBlur);
    window.removeEventListener('pagehide', this.onPageHide);
    document.removeEventListener('visibilitychange', this.onVisibility);
    const h = this.host;
    if (h) {
      h.removeEventListener('pointerdown', this.onPointerDown);
      h.removeEventListener('pointerup', this.onPointerUp);
      h.removeEventListener('pointercancel', this.onPointerCancel);
      h.removeEventListener('contextmenu', this.onContextMenu);
    }
    this.stopRepeat();
    this.heldKeys = [];
  }

  private onContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  private onKeyDown = (e: KeyboardEvent): void => {
    if (this.destroyed || e.ctrlKey || e.metaKey || e.altKey) return;
    const target = e.target as HTMLElement | null;
    if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
    this.opts?.sound.unlock();

    if (e.key === 'Escape') {
      e.preventDefault();
      if (e.repeat || this.cleared) return;
      this.syncElapsed();
      this.saveProgress(true);
      this.opts?.callbacks.onRequestExit();
      return;
    }
    const dir = KEY_DIR[e.key];
    if (!dir) return;
    e.preventDefault();
    if (e.repeat) return; // 长按由自有节流驱动，保证单步清晰不粘连
    const key = dir;
    this.heldKeys = this.heldKeys.filter((k) => k !== key);
    this.heldKeys.push(key);
    this.move(dir);
    this.startRepeat();
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    const dir = KEY_DIR[e.key];
    if (!dir) return;
    this.heldKeys = this.heldKeys.filter((k) => k !== dir);
    if (this.heldKeys.length === 0) this.stopRepeat();
    else this.startRepeat();
  };

  private onBlur = (): void => {
    this.heldKeys = [];
    this.stopRepeat();
  };

  private startRepeat(): void {
    this.stopRepeat();
    const fire = (interval: number): void => {
      this.repeatTimer = window.setTimeout(() => {
        const dir = this.heldKeys[this.heldKeys.length - 1] as Direction | undefined;
        if (!dir || this.destroyed) return;
        this.move(dir);
        fire(KEY_REPEAT_INTERVAL_MS);
      }, interval);
    };
    fire(KEY_REPEAT_DELAY_MS);
  }

  private stopRepeat(): void {
    if (this.repeatTimer !== null) window.clearTimeout(this.repeatTimer);
    this.repeatTimer = null;
  }

  private onPointerDown = (e: PointerEvent): void => {
    this.opts?.sound.unlock();
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    this.pointerStart = { x: e.clientX, y: e.clientY, t: performance.now(), id: e.pointerId };
  };

  private onPointerUp = (e: PointerEvent): void => {
    const s = this.pointerStart;
    this.pointerStart = null;
    if (!s || s.id !== e.pointerId || this.cleared) return;
    const dx = e.clientX - s.x;
    const dy = e.clientY - s.y;
    const dist = Math.hypot(dx, dy);
    if (dist >= SWIPE_MIN_PX) {
      this.move(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up');
      return;
    }
    if (dist <= TAP_MAX_PX && performance.now() - s.t <= TAP_MAX_MS) {
      // 画布四向轻点：按点击点相对毛球的主轴方向
      const canvas = this.renderer?.getCanvas();
      const pos = this.renderer?.getPlayerScreenPosition();
      if (!canvas || !pos) return;
      const rect = canvas.getBoundingClientRect();
      const tx = e.clientX - rect.left - pos.x;
      const ty = e.clientY - rect.top - pos.y;
      if (Math.hypot(tx, ty) < 4) return;
      this.move(Math.abs(tx) > Math.abs(ty) ? (tx > 0 ? 'right' : 'left') : ty > 0 ? 'down' : 'up');
    }
  };

  private onPointerCancel = (): void => {
    this.pointerStart = null;
  };

  private onVisibility = (): void => {
    if (this.destroyed || !this.level) return;
    if (document.visibilityState === 'hidden') {
      if (this.running) {
        this.baseElapsed = this.elapsed();
        this.running = false;
        this.syncElapsed();
        this.stopRepeat();
        this.heldKeys = [];
        if (!this.cleared) this.saveProgress(true);
      }
    } else if (!this.running) {
      this.running = true;
      this.resumedAt = performance.now();
    }
  };

  private onPageHide = (): void => {
    if (this.destroyed || this.cleared) return;
    this.syncElapsed();
    this.saveProgress(true);
  };
}

function clampN(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}
