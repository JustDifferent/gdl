/**
 * 暗夜迷宫 — 迷宫 2D 渲染器
 *
 * - 纯黑底 #0B0B0C，冷白微光 #F2F6FF，无彩色
 * - 十字视野（遇墙截断），150ms 光照扩散
 * - 黑雾记忆、裂隙 / 暗雾 / 假墙 / 黑暗回溯 的视觉表现
 *
 * 时间基准：所有动画与 DebuffState 中的时间戳均使用 `performance.now()`。
 */
import { CELL, GAME_CONSTANTS } from '../types/game';
import type { DebuffState, Direction, FootprintRecord, LevelData } from '../types/game';
import { decodeRLE } from '../core/rle';
import { computeFootprintOpacity } from '../core/storage';

const BG = '#0B0B0C';
const GLOW_RGB = '242,246,255';

const LIGHT_FADE_IN_MS = GAME_CONSTANTS.LIGHT_DIFFUSE_MS;
const LIGHT_FADE_OUT_MS = 420;
const BREATH_PERIOD_MS = 4000;
const BREATH_AMPLITUDE = 0.08;
const BACKTRACK_FLASH_MS = 1800;
const CLEAR_GLOW_MS = 1300;
const FOG_CLEAR_MS = 1400;
const FOG_BORN_MS = 600;

// ───────────────────────── 工具 ─────────────────────────

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

function smooth(p: number): number {
  const t = clamp(p, 0, 1);
  return t * t * (3 - 2 * t);
}

function easeOutCubic(p: number): number {
  const t = clamp(p, 0, 1);
  return 1 - Math.pow(1 - t, 3);
}

/** 对格子坐标的确定性伪随机 (0..1) */
function h2(x: number, y: number, k: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(k | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function dirVec(d: Direction): { dx: number; dy: number } {
  switch (d) {
    case 'up':
      return { dx: 0, dy: -1 };
    case 'down':
      return { dx: 0, dy: 1 };
    case 'left':
      return { dx: -1, dy: 0 };
    default:
      return { dx: 1, dy: 0 };
  }
}

// ───────────────────────── 星絮毛球（共享绘制） ─────────────────────────

interface FuzzParticle {
  a: number;
  rf: number;
  sz: number;
  ph: number;
  sp: number;
  al: number;
}

const FUZZ: FuzzParticle[] = (() => {
  const out: FuzzParticle[] = [];
  let s = 90210;
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  for (let i = 0; i < 46; i++) {
    out.push({
      a: rnd() * Math.PI * 2,
      rf: Math.sqrt(rnd()) * 0.98,
      sz: 0.55 + rnd() * 0.9,
      ph: rnd() * Math.PI * 2,
      sp: (rnd() - 0.5) * 2,
      al: 0.35 + rnd() * 0.55,
    });
  }
  return out;
})();

export interface FuzzballOpts {
  /** 光晕外延像素 (默认 10，范围建议 8–12) */
  glowPx?: number;
  /** 整体亮度 0..1+ (默认 1) */
  intensity?: number;
  squashX?: number;
  squashY?: number;
  /** 是否启用 4 秒呼吸 (默认 true) */
  breathe?: boolean;
}

/** 绘制柔软蓬松的微光粒子团。timeMs 为任意单调时间。 */
export function drawFuzzball(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  radius: number,
  timeMs: number,
  opts: FuzzballOpts = {},
): void {
  const glowPx = opts.glowPx ?? 10;
  const I = opts.intensity ?? 1;
  if (I <= 0.001) return;
  const sx = opts.squashX ?? 1;
  const sy = opts.squashY ?? 1;
  const breath = opts.breathe === false ? 0 : Math.sin((timeMs / BREATH_PERIOD_MS) * Math.PI * 2);
  const k = 1 + BREATH_AMPLITUDE * breath;
  const r = radius * k;

  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(sx, sy);

  // 外圈柔光晕
  const gR = r + glowPx * (1 + 0.06 * breath);
  const glow = ctx.createRadialGradient(0, 0, r * 0.5, 0, 0, gR);
  glow.addColorStop(0, `rgba(${GLOW_RGB},${0.26 * I})`);
  glow.addColorStop(0.55, `rgba(${GLOW_RGB},${0.08 * I})`);
  glow.addColorStop(1, `rgba(${GLOW_RGB},0)`);
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, gR, 0, Math.PI * 2);
  ctx.fill();

  // 内核
  const core = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 1.05);
  core.addColorStop(0, `rgba(${GLOW_RGB},${0.72 * I})`);
  core.addColorStop(0.5, `rgba(${GLOW_RGB},${0.3 * I})`);
  core.addColorStop(1, `rgba(${GLOW_RGB},0)`);
  ctx.fillStyle = core;
  ctx.beginPath();
  ctx.arc(0, 0, r * 1.05, 0, Math.PI * 2);
  ctx.fill();

  // 蓬松絮粒
  for (let i = 0; i < FUZZ.length; i++) {
    const p = FUZZ[i];
    const ang = p.a + timeMs * 0.00035 * p.sp;
    const wob = 1 + 0.12 * Math.sin(timeMs * 0.0011 + p.ph);
    const rr = p.rf * r * wob;
    const x = Math.cos(ang) * rr;
    const y = Math.sin(ang) * rr;
    const tw = 0.75 + 0.25 * Math.sin(timeMs * 0.002 + p.ph * 2);
    ctx.fillStyle = `rgba(${GLOW_RGB},${clamp(p.al * tw * I * 0.85, 0, 1)})`;
    ctx.beginPath();
    ctx.arc(x, y, Math.max(0.6, radius * 0.11 * p.sz), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

// ───────────────────────── 渲染器 ─────────────────────────

interface FogEntry {
  x: number;
  y: number;
  lastVisit: number;
  op: number;
  born: number;
}

interface FadingFog {
  entries: FogEntry[];
  start: number;
}

export class MazeRenderer {
  private container: HTMLElement | null = null;
  private prevPosition: string | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private raf = 0;
  private lastFrame = 0;

  private W = 1;
  private H = 1;
  private dpr = 1;
  private cs = 48;

  // 关卡
  private mapW = 0;
  private mapH = 0;
  private grid: Uint8Array = new Uint8Array(0);
  private light: Float32Array = new Float32Array(0);
  private active = new Set<number>();
  private prevVisible = new Set<number>();
  private fakeStart = new Map<number, number>();
  private crackCache = new Map<number, number[][]>();

  // 黑雾记忆
  private fog = new Map<number, FogEntry>();
  private fadingFog: FadingFog[] = [];
  private fogRefreshAt = 0;
  private fogSprite: HTMLCanvasElement | null = null;
  private fogSpriteSize = 0;

  // 玩家
  private px = 0;
  private py = 0;
  private fromX = 0;
  private fromY = 0;
  private moveStart = 0;
  private moveDur = 1;
  private lastMoveVecX = 0;
  private lastMoveVecY = 0;
  private bumpDir: Direction | null = null;
  private bumpStart = -9999;
  private camX = 0;
  private camY = 0;
  private hasPlayer = false;

  // 状态
  private visionRange: number = GAME_CONSTANTS.BASE_VISION_RANGE;
  private debuff: DebuffState = { riftStacks: 0, riftUntil: 0, mistUntil: 0, darkBacktrackFlashAt: 0 };
  private riftPulseAt = -9999;
  private lightLevel = 1;
  private fade = 1;
  private introStart = 0;
  private clearGlowAt = -1;
  private blurPx = 0;

  private onWinResize = (): void => this.resize();

  // ───────────── 生命周期 ─────────────

  mount(container: HTMLElement): void {
    if (this.canvas) this.destroy();
    this.container = container;
    if (getComputedStyle(container).position === 'static') {
      this.prevPosition = container.style.position;
      container.style.position = 'relative';
    }
    const canvas = document.createElement('canvas');
    canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;display:block;background:${BG};touch-action:none;user-select:none;-webkit-user-select:none;outline:none;`;
    canvas.setAttribute('aria-label', '暗夜迷宫');
    container.appendChild(canvas);
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(container);
    }
    window.addEventListener('resize', this.onWinResize);
    this.introStart = performance.now();
    this.lastFrame = this.introStart;
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.removeEventListener('resize', this.onWinResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.canvas?.remove();
    if (this.container && this.prevPosition !== null) this.container.style.position = this.prevPosition;
    this.prevPosition = null;
    this.canvas = null;
    this.ctx = null;
    this.container = null;
    this.fogSprite = null;
  }

  getCanvas(): HTMLCanvasElement | null {
    return this.canvas;
  }

  // ───────────── 数据接口 ─────────────

  setLevel(level: LevelData, grid?: Uint8Array): void {
    this.mapW = level.width;
    this.mapH = level.height;
    this.grid = grid ?? decodeRLE(level.mapRLE, level.width * level.height);
    this.light = new Float32Array(this.mapW * this.mapH);
    this.active.clear();
    this.prevVisible.clear();
    this.fakeStart.clear();
    this.crackCache.clear();
    this.fog.clear();
    this.fadingFog = [];
    this.fade = 1;
    this.clearGlowAt = -1;
    this.visionRange = GAME_CONSTANTS.BASE_VISION_RANGE;
    this.lightLevel = 1;
    this.hasPlayer = false;
    this.introStart = performance.now();
    this.setDebuff({ riftStacks: 0, riftUntil: 0, mistUntil: 0, darkBacktrackFlashAt: 0 });
  }

  /** 整体替换黑雾记忆（进入关卡时传入已持久化的足迹） */
  setFootprints(records: FootprintRecord[]): void {
    this.fog.clear();
    const now = performance.now();
    for (const r of records) this.addFootprint(r.x, r.y, r.lastVisit, now - FOG_BORN_MS * 2);
    this.refreshFog(true);
  }

  addFootprint(x: number, y: number, lastVisit: number, born: number = performance.now()): void {
    if (x < 0 || y < 0 || x >= this.mapW || y >= this.mapH) return;
    const idx = y * this.mapW + x;
    const op = clamp(computeFootprintOpacity(lastVisit, Date.now()), 0, 1);
    this.fog.set(idx, { x, y, lastVisit, op, born: this.fog.has(idx) ? this.fog.get(idx)!.born : born });
  }

  /** 黑暗回溯：已探索区域重归黑暗。animated 时旧黑雾缓慢散去。 */
  clearMemory(animated = true): void {
    if (animated && this.fog.size > 0) {
      this.fadingFog.push({ entries: Array.from(this.fog.values()), start: performance.now() });
    }
    this.fog.clear();
  }

  /** 瞬时放置毛球 */
  setPlayer(x: number, y: number): void {
    this.px = x;
    this.py = y;
    this.fromX = x;
    this.fromY = y;
    this.moveStart = -9999;
    this.camX = x + 0.5;
    this.camY = y + 0.5;
    this.hasPlayer = true;
  }

  /** 平滑移动到相邻格 */
  movePlayer(x: number, y: number, durationMs = 110): void {
    const now = performance.now();
    const cur = this.currentPos(now);
    this.fromX = cur.x;
    this.fromY = cur.y;
    this.lastMoveVecX = x - this.px;
    this.lastMoveVecY = y - this.py;
    this.px = x;
    this.py = y;
    this.moveStart = now;
    this.moveDur = Math.max(30, durationMs);
    this.hasPlayer = true;
  }

  bump(dir: Direction): void {
    this.bumpDir = dir;
    this.bumpStart = performance.now();
  }

  setVisionRange(range: number): void {
    this.visionRange = clamp(Math.round(range), GAME_CONSTANTS.MIN_VISION_RANGE, GAME_CONSTANTS.BASE_VISION_RANGE);
  }

  setDebuff(d: DebuffState): void {
    if (d.riftStacks > this.debuff.riftStacks) this.riftPulseAt = performance.now();
    this.debuff = { ...d };
  }

  /** 微光亮度 0.5..1（停滞时变暗） */
  setLightLevel(v: number): void {
    this.lightLevel = clamp(v, 0.3, 1);
  }

  /** 整体可见度 0..1（过关淡出） */
  setFade(v: number): void {
    this.fade = clamp(v, 0, 1);
  }

  triggerClearGlow(): void {
    this.clearGlowAt = performance.now();
  }

  getCellSize(): number {
    return this.cs;
  }

  /** 毛球相对画布左上角的 CSS 像素坐标（用于点击方向判定） */
  getPlayerScreenPosition(): { x: number; y: number } {
    const p = this.currentPos(performance.now());
    return {
      x: this.W / 2 + (p.x + 0.5 - this.camX) * this.cs,
      y: this.H / 2 + (p.y + 0.5 - this.camY) * this.cs,
    };
  }

  // ───────────── 内部 ─────────────

  private resize(): void {
    if (!this.canvas || !this.container) return;
    const rect = this.container.getBoundingClientRect();
    const W = Math.max(1, Math.round(rect.width));
    const H = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.W = W;
    this.H = H;
    this.dpr = dpr;
    this.canvas.width = Math.round(W * dpr);
    this.canvas.height = Math.round(H * dpr);
    // 舒适格大小：保证 7 格十字视野 + 边距在任何视口都清晰舒展
    const span = GAME_CONSTANTS.BASE_VISION_RANGE * 2 + 1 + 2.4;
    this.cs = Math.round(clamp(Math.min(W, H) / span, 30, 78));
    this.fogSprite = null;
  }

  private currentPos(now: number): { x: number; y: number } {
    if (!this.hasPlayer) return { x: this.px, y: this.py };
    const p = easeOutCubic((now - this.moveStart) / this.moveDur);
    return { x: this.fromX + (this.px - this.fromX) * p, y: this.fromY + (this.py - this.fromY) * p };
  }

  private isSolid(x: number, y: number): boolean {
    if (x < 0 || y < 0 || x >= this.mapW || y >= this.mapH) return true;
    const c = this.grid[y * this.mapW + x];
    return c === CELL.WALL || c === CELL.FAKE_WALL;
  }

  private refreshFog(force: boolean): void {
    const now = performance.now();
    if (!force && now < this.fogRefreshAt) return;
    this.fogRefreshAt = now + 1500;
    const real = Date.now();
    for (const e of this.fog.values()) e.op = clamp(computeFootprintOpacity(e.lastVisit, real), 0, 1);
  }

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const ctx = this.ctx;
    if (!ctx || document.hidden) {
      this.lastFrame = now;
      return;
    }
    const dt = Math.min(64, now - this.lastFrame);
    this.lastFrame = now;
    this.draw(ctx, now, dt);
  };

  private draw(ctx: CanvasRenderingContext2D, now: number, dt: number): void {
    const { W, H, dpr, cs } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    if (!this.hasPlayer || this.mapW === 0) return;

    // 相机平滑跟随
    const pos = this.currentPos(now);
    const tx = pos.x + 0.5;
    const ty = pos.y + 0.5;
    const k = 1 - Math.exp(-dt / 70);
    this.camX += (tx - this.camX) * k;
    this.camY += (ty - this.camY) * k;

    // 撞墙微位移
    let bx = 0;
    let by = 0;
    if (this.bumpDir) {
      const bp = (now - this.bumpStart) / 190;
      if (bp >= 1) this.bumpDir = null;
      else {
        const v = dirVec(this.bumpDir);
        const m = 0.13 * Math.sin(Math.PI * clamp(bp, 0, 1));
        bx = v.dx * m;
        by = v.dy * m;
      }
    }

    this.updateLight(now, dt);
    this.refreshFog(false);

    const ox = W / 2 - this.camX * cs;
    const oy = H / 2 - this.camY * cs;

    this.drawFog(ctx, now, ox, oy);
    this.drawLitCells(ctx, now, ox, oy);
    this.drawMistOverlay(ctx, now, pos.x, pos.y, ox, oy);
    this.drawPlayer(ctx, now, pos.x + bx, pos.y + by, ox, oy);
    this.drawRiftPulse(ctx, now, ox, oy, pos.x, pos.y);
    this.drawBacktrackRipple(ctx, now);
    this.drawClearGlow(ctx, now, ox, oy, pos.x, pos.y);

    // 入场 / 淡出遮罩
    const vis = this.fade * easeOutCubic((now - this.introStart) / 700);
    if (vis < 0.999) {
      ctx.globalAlpha = 1 - vis;
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }

  // ───────────── 光照 ─────────────

  private updateLight(now: number, dt: number): void {
    const range = this.visionRange;
    const visible = new Map<number, number>();
    const w = this.mapW;
    const addCell = (x: number, y: number, dist: number): void => {
      visible.set(y * w + x, clamp((1 - 0.16 * dist) * this.lightLevel, 0.05, 1));
    };
    const cx = this.px;
    const cy = this.py;
    addCell(cx, cy, 0);
    const dirs: Array<[number, number]> = [
      [0, -1],
      [0, 1],
      [-1, 0],
      [1, 0],
    ];
    for (const [dx, dy] of dirs) {
      for (let d = 1; d <= range; d++) {
        const x = cx + dx * d;
        const y = cy + dy * d;
        if (x < 0 || y < 0 || x >= this.mapW || y >= this.mapH) break;
        addCell(x, y, d);
        if (this.isSolid(x, y)) break; // 光线被墙体截断
      }
    }

    // 刚进入光照的假墙：开始虚化计时
    for (const idx of visible.keys()) {
      if (!this.prevVisible.has(idx)) {
        if (this.grid[idx] === CELL.FAKE_WALL && this.light[idx] < 0.3) this.fakeStart.set(idx, now);
        this.active.add(idx);
      }
    }
    this.prevVisible = new Set(visible.keys());

    const inStep = dt / LIGHT_FADE_IN_MS;
    const outStep = dt / LIGHT_FADE_OUT_MS;
    for (const idx of this.active) {
      const target = visible.get(idx) ?? 0;
      const cur = this.light[idx];
      let next = cur;
      if (target > cur) next = Math.min(target, cur + inStep * Math.max(target, 0.3));
      else if (target < cur) next = Math.max(target, cur - outStep);
      this.light[idx] = next;
      if (next <= 0.002 && target === 0) {
        this.light[idx] = 0;
        this.active.delete(idx);
      }
    }
  }

  private visibleBounds(ox: number, oy: number): { x0: number; y0: number; x1: number; y1: number } {
    const { cs, W, H } = this;
    return {
      x0: Math.max(0, Math.floor(-ox / cs) - 1),
      y0: Math.max(0, Math.floor(-oy / cs) - 1),
      x1: Math.min(this.mapW - 1, Math.ceil((W - ox) / cs) + 1),
      y1: Math.min(this.mapH - 1, Math.ceil((H - oy) / cs) + 1),
    };
  }

  // ───────────── 黑雾记忆 ─────────────

  private getFogSprite(): HTMLCanvasElement {
    const size = Math.round(this.cs * 1.25 * this.dpr);
    if (this.fogSprite && this.fogSpriteSize === size) return this.fogSprite;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    if (g) {
      const grad = g.createRadialGradient(size / 2, size / 2, size * 0.05, size / 2, size / 2, size / 2);
      grad.addColorStop(0, 'rgba(170,176,188,1)');
      grad.addColorStop(0.55, 'rgba(150,156,168,0.7)');
      grad.addColorStop(1, 'rgba(130,136,148,0)');
      g.fillStyle = grad;
      g.fillRect(0, 0, size, size);
    }
    this.fogSprite = c;
    this.fogSpriteSize = size;
    return c;
  }

  private drawFog(ctx: CanvasRenderingContext2D, now: number, ox: number, oy: number): void {
    if (this.fog.size === 0 && this.fadingFog.length === 0) return;
    const { cs, mapW } = this;
    const sprite = this.getFogSprite();
    const sz = cs * 1.25;
    const off = (sz - cs) / 2;
    const b = this.visibleBounds(ox, oy);

    const drawEntry = (e: FogEntry, mul: number): void => {
      if (e.x < b.x0 || e.x > b.x1 || e.y < b.y0 || e.y > b.y1) return;
      const idx = e.y * mapW + e.x;
      const lit = this.light[idx];
      const born = clamp((now - e.born) / FOG_BORN_MS, 0, 1);
      const a = e.op * mul * born * (1 - 0.65 * lit);
      if (a <= 0.004) return;
      ctx.globalAlpha = a;
      ctx.drawImage(sprite, ox + e.x * cs - off, oy + e.y * cs - off, sz, sz);
    };

    for (const e of this.fog.values()) drawEntry(e, 1);
    if (this.fadingFog.length > 0) {
      this.fadingFog = this.fadingFog.filter((f) => now - f.start < FOG_CLEAR_MS);
      for (const f of this.fadingFog) {
        const mul = 1 - smooth((now - f.start) / FOG_CLEAR_MS);
        for (const e of f.entries) drawEntry(e, mul);
      }
    }
    ctx.globalAlpha = 1;
  }

  // ───────────── 视野内格子 ─────────────

  private drawLitCells(ctx: CanvasRenderingContext2D, now: number, ox: number, oy: number): void {
    const { cs, mapW } = this;
    for (const idx of this.active) {
      const L = this.light[idx];
      if (L <= 0.003) continue;
      const x = idx % mapW;
      const y = (idx / mapW) | 0;
      const sx = ox + x * cs;
      const sy = oy + y * cs;
      if (sx < -cs || sy < -cs || sx > this.W || sy > this.H) continue;
      const c = this.grid[idx];
      switch (c) {
        case CELL.WALL:
          this.drawWall(ctx, x, y, sx, sy, L);
          break;
        case CELL.FAKE_WALL: {
          const st = this.fakeStart.get(idx);
          let ghost = 1;
          if (st !== undefined) {
            const p = clamp((now - st) / GAME_CONSTANTS.FAKE_WALL_FADE_MS, 0, 1);
            const flicker = 1 - 0.14 * (1 - p) * Math.sin(now / 170 + idx);
            ghost = (0.2 + 0.8 * smooth(p)) * flicker;
          }
          this.drawWall(ctx, x, y, sx, sy, L * ghost);
          break;
        }
        case CELL.RIFT:
          this.drawRift(ctx, x, y, sx, sy, L, now);
          break;
        case CELL.MIST:
          this.drawMistCell(ctx, sx, sy, L, now, idx);
          break;
        default:
          break; // 空地与出口：纯黑，完全一致
      }
    }
  }

  private drawWall(ctx: CanvasRenderingContext2D, x: number, y: number, sx: number, sy: number, a: number): void {
    const cs = this.cs;
    if (a <= 0.004) return;
    // 极低对比的灰质感底
    ctx.fillStyle = `rgba(200,206,220,${0.05 * a})`;
    ctx.fillRect(sx, sy, cs, cs);

    // 细腻颗粒
    ctx.fillStyle = `rgba(210,216,230,${0.13 * a})`;
    for (let i = 0; i < 4; i++) {
      const px = sx + (0.12 + 0.76 * h2(x, y, i * 2 + 1)) * cs;
      const py = sy + (0.12 + 0.76 * h2(x, y, i * 2 + 2)) * cs;
      ctx.fillRect(px, py, 1, 1);
    }
    // 发丝纹
    ctx.strokeStyle = `rgba(200,206,220,${0.07 * a})`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let i = 0; i < 2; i++) {
      const hx = sx + (0.15 + 0.7 * h2(x, y, 20 + i)) * cs;
      const hy = sy + (0.1 + 0.4 * h2(x, y, 30 + i)) * cs;
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx + (h2(x, y, 40 + i) - 0.5) * cs * 0.3, hy + cs * (0.2 + 0.25 * h2(x, y, 50 + i)));
    }
    ctx.stroke();

    // 轮廓：仅在与非墙体相邻的边勾线
    ctx.strokeStyle = `rgba(206,212,226,${0.34 * a})`;
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    if (!this.isSolid(x, y - 1)) {
      ctx.moveTo(sx, sy + 0.5);
      ctx.lineTo(sx + cs, sy + 0.5);
    }
    if (!this.isSolid(x, y + 1)) {
      ctx.moveTo(sx, sy + cs - 0.5);
      ctx.lineTo(sx + cs, sy + cs - 0.5);
    }
    if (!this.isSolid(x - 1, y)) {
      ctx.moveTo(sx + 0.5, sy);
      ctx.lineTo(sx + 0.5, sy + cs);
    }
    if (!this.isSolid(x + 1, y)) {
      ctx.moveTo(sx + cs - 0.5, sy);
      ctx.lineTo(sx + cs - 0.5, sy + cs);
    }
    ctx.stroke();
  }

  private getCracks(x: number, y: number): number[][] {
    const idx = y * this.mapW + x;
    let c = this.crackCache.get(idx);
    if (c) return c;
    c = [];
    const n = 3 + Math.floor(h2(x, y, 91) * 2);
    for (let i = 0; i < n; i++) {
      let ang = h2(x, y, 100 + i) * Math.PI * 2;
      let px = 0.5 + (h2(x, y, 110 + i) - 0.5) * 0.2;
      let py = 0.5 + (h2(x, y, 120 + i) - 0.5) * 0.2;
      const pts = [px, py];
      const segs = 3 + Math.floor(h2(x, y, 130 + i) * 2);
      for (let s = 0; s < segs; s++) {
        ang += (h2(x, y, 140 + i * 7 + s) - 0.5) * 1.3;
        const len = 0.12 + 0.13 * h2(x, y, 170 + i * 7 + s);
        px += Math.cos(ang) * len;
        py += Math.sin(ang) * len;
        pts.push(px, py);
      }
      c.push(pts);
    }
    this.crackCache.set(idx, c);
    return c;
  }

  private drawRift(ctx: CanvasRenderingContext2D, x: number, y: number, sx: number, sy: number, L: number, now: number): void {
    const cs = this.cs;
    const pulse = 0.5 + 0.5 * Math.sin(now / 900 + x * 1.7 + y * 2.3);
    // 底部微弱的暗纹光
    const g = ctx.createRadialGradient(sx + cs / 2, sy + cs / 2, 0, sx + cs / 2, sy + cs / 2, cs * 0.6);
    g.addColorStop(0, `rgba(${GLOW_RGB},${0.05 * L * (0.6 + 0.4 * pulse)})`);
    g.addColorStop(1, `rgba(${GLOW_RGB},0)`);
    ctx.fillStyle = g;
    ctx.fillRect(sx, sy, cs, cs);

    ctx.strokeStyle = `rgba(${GLOW_RGB},${(0.12 + 0.12 * pulse) * L})`;
    ctx.lineWidth = 1;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const pts of this.getCracks(x, y)) {
      ctx.beginPath();
      ctx.moveTo(sx + pts[0] * cs, sy + pts[1] * cs);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(sx + pts[i] * cs, sy + pts[i + 1] * cs);
      ctx.stroke();
    }
  }

  private drawMistCell(ctx: CanvasRenderingContext2D, sx: number, sy: number, L: number, now: number, idx: number): void {
    const cs = this.cs;
    const t = now / 1000;
    for (let i = 0; i < 3; i++) {
      const ph = idx * 0.37 + i * 2.1;
      const bx = sx + cs * (0.5 + 0.28 * Math.sin(t * 0.35 + ph));
      const by = sy + cs * (0.5 + 0.28 * Math.cos(t * 0.28 + ph * 1.3));
      const r = cs * (0.5 + 0.12 * Math.sin(t * 0.5 + ph));
      const g = ctx.createRadialGradient(bx, by, 0, bx, by, r);
      g.addColorStop(0, `rgba(128,134,148,${0.11 * L})`);
      g.addColorStop(1, 'rgba(128,134,148,0)');
      ctx.fillStyle = g;
      ctx.fillRect(bx - r, by - r, r * 2, r * 2);
    }
  }

  // ───────────── 毛球 ─────────────

  private drawPlayer(ctx: CanvasRenderingContext2D, now: number, x: number, y: number, ox: number, oy: number): void {
    const cs = this.cs;
    const cx = ox + (x + 0.5) * cs;
    const cy = oy + (y + 0.5) * cs;
    const r = cs * 0.25;
    // 移动时轻微拉伸
    const mp = clamp((now - this.moveStart) / this.moveDur, 0, 1);
    const stretch = 0.1 * Math.sin(Math.PI * mp);
    const horiz = Math.abs(this.lastMoveVecX) > Math.abs(this.lastMoveVecY);
    const sx = 1 + (horiz ? stretch : -stretch * 0.6);
    const sy = 1 + (horiz ? -stretch * 0.6 : stretch);
    const idleDim = 0.75 + 0.25 * this.lightLevel;
    drawFuzzball(ctx, cx, cy, r, now, {
      glowPx: clamp(cs * 0.2, 8, 12),
      intensity: idleDim,
      squashX: sx,
      squashY: sy,
    });
  }

  // ───────────── 干扰物特效 ─────────────

  private drawMistOverlay(ctx: CanvasRenderingContext2D, now: number, px: number, py: number, ox: number, oy: number): void {
    const until = this.debuff.mistUntil;
    const start = until - GAME_CONSTANTS.MIST_DURATION_MS;
    let e = 0;
    if (now >= start && now < until) {
      e = clamp((now - start) / 320, 0, 1) * clamp((until - now) / 650, 0, 1);
    }
    // 画面柔和模糊（CSS filter，Safari 同样支持）
    const blur = Math.round(e * 3.2 * 2) / 2;
    if (blur !== this.blurPx && this.canvas) {
      this.blurPx = blur;
      this.canvas.style.filter = blur > 0 ? `blur(${blur}px)` : '';
    }
    if (e <= 0.01) return;
    const { cs, W, H } = this;
    const cx = ox + (px + 0.5) * cs;
    const cy = oy + (py + 0.5) * cs;
    const t = now / 1000;
    const R = Math.max(W, H) * 0.55;
    for (let i = 0; i < 5; i++) {
      const a = t * 0.3 + i * 1.256;
      const bx = cx + Math.cos(a) * cs * (1.6 + 0.5 * Math.sin(t * 0.4 + i));
      const by = cy + Math.sin(a * 0.9) * cs * (1.6 + 0.5 * Math.cos(t * 0.35 + i));
      const r = Math.min(R, cs * (3.6 + i * 0.35));
      const g = ctx.createRadialGradient(bx, by, 0, bx, by, r);
      g.addColorStop(0, `rgba(11,11,12,${0.5 * e})`);
      g.addColorStop(0.6, `rgba(11,11,12,${0.22 * e})`);
      g.addColorStop(1, 'rgba(11,11,12,0)');
      ctx.fillStyle = g;
      ctx.fillRect(bx - r, by - r, r * 2, r * 2);
    }
    // 低对比暗雾纹理
    for (let i = 0; i < 4; i++) {
      const bx = cx + Math.sin(t * 0.22 + i * 1.7) * cs * 2.4;
      const by = cy + Math.cos(t * 0.19 + i * 2.3) * cs * 2.0;
      const r = cs * 2.4;
      const g = ctx.createRadialGradient(bx, by, 0, bx, by, r);
      g.addColorStop(0, `rgba(140,146,158,${0.07 * e})`);
      g.addColorStop(1, 'rgba(140,146,158,0)');
      ctx.fillStyle = g;
      ctx.fillRect(bx - r, by - r, r * 2, r * 2);
    }
  }

  private drawRiftPulse(ctx: CanvasRenderingContext2D, now: number, ox: number, oy: number, px: number, py: number): void {
    const p = (now - this.riftPulseAt) / 900;
    if (p < 0 || p >= 1) return;
    const cs = this.cs;
    const cx = ox + (px + 0.5) * cs;
    const cy = oy + (py + 0.5) * cs;
    const r = cs * (0.6 + 3.2 * easeOutCubic(p));
    ctx.strokeStyle = `rgba(${GLOW_RGB},${0.2 * (1 - p)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.stroke();
  }

  private drawBacktrackRipple(ctx: CanvasRenderingContext2D, now: number): void {
    const t0 = this.debuff.darkBacktrackFlashAt;
    if (!t0) return;
    const age = now - t0;
    if (age < 0 || age >= BACKTRACK_FLASH_MS) return;
    const p = age / BACKTRACK_FLASH_MS;
    const { W, H } = this;
    const maxR = Math.hypot(W, H) * 0.5;
    const env = Math.sin(Math.PI * p);
    for (let i = 0; i < 3; i++) {
      const q = clamp(p - i * 0.12, 0, 1);
      if (q <= 0) continue;
      const r = maxR * (1 - easeOutCubic(q) * 0.92);
      const a = 0.14 * env * (1 - i * 0.28);
      ctx.strokeStyle = `rgba(176,182,196,${a})`;
      ctx.lineWidth = 10 - i * 3;
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = `rgba(${GLOW_RGB},${a * 0.8})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(W / 2, H / 2, r, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private drawClearGlow(ctx: CanvasRenderingContext2D, now: number, ox: number, oy: number, px: number, py: number): void {
    if (this.clearGlowAt < 0) return;
    const p = clamp((now - this.clearGlowAt) / CLEAR_GLOW_MS, 0, 1);
    const cs = this.cs;
    const cx = ox + (px + 0.5) * cs;
    const cy = oy + (py + 0.5) * cs;
    const r = cs * (0.8 + 5.5 * easeOutCubic(p));
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(${GLOW_RGB},${0.3 * smooth(p)})`);
    g.addColorStop(0.5, `rgba(${GLOW_RGB},${0.09 * smooth(p)})`);
    g.addColorStop(1, `rgba(${GLOW_RGB},0)`);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}
