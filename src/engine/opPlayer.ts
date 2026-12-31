/**
 * 暗夜迷宫 — OP 演出播放器（PRD 6.1）
 *
 * 三段全屏沉浸式动画：开场 / 间隔 / 终局。
 * 全部由 Canvas 2D 实时绘制，淡入淡出 0.6–1.2s，绝无强闪。
 * 每个 play* 返回的 Promise 在画面完全回到黑色时 resolve，
 * 随后覆盖层再柔和淡出并自行移除，便于调用方在其下方无缝挂载下一画面。
 */
import { drawFuzzball } from './mazeCanvas';
import type { SoundEngine } from './audio';

const BG = '#0B0B0C';
const GLOW = '242,246,255';
const FONT = '"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans SC",sans-serif';

function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}
function smooth(p: number): number {
  const t = clamp(p, 0, 1);
  return t * t * (3 - 2 * t);
}
function easeInOut(p: number): number {
  const t = clamp(p, 0, 1);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}
/** 区间窗口：t 在 [a,b] 内由 0→1 */
function ramp(t: number, a: number, b: number): number {
  return smooth((t - a) / (b - a));
}

// ───────────────────────── 舞台（覆盖层 + 画布 + 时间轴） ─────────────────────────

type DrawFn = (st: Stage, ctx: CanvasRenderingContext2D, W: number, H: number, t: number, now: number) => void;

class Stage {
  readonly overlay: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private container: HTMLElement;
  private prevPosition: string | null = null;
  W = 1;
  H = 1;
  private dpr = 1;
  /** 虚拟时间（秒），受 rate 影响 */
  t = 0;
  /** 真实经过时间（秒） */
  realT = 0;
  private rate = 1;
  targetRate = 1;
  private raf = 0;
  private last = 0;
  private outStart = -1;
  private outMs = 900;
  private done = false;
  private draw: DrawFn | null = null;
  private resolveFn: (() => void) | null = null;
  onKey: ((e: KeyboardEvent) => void) | null = null;
  onPointer: ((e: PointerEvent) => void) | null = null;
  private resizeObs: ResizeObserver | null = null;

  constructor(container: HTMLElement, fadeInMs: number) {
    this.container = container;
    if (getComputedStyle(container).position === 'static') {
      this.prevPosition = container.style.position;
      container.style.position = 'relative';
    }
    const overlay = document.createElement('div');
    overlay.setAttribute('role', 'presentation');
    overlay.style.cssText = `position:fixed;inset:0;z-index:1000;background:${BG};opacity:0;transition:opacity ${fadeInMs}ms ease;touch-action:none;user-select:none;-webkit-user-select:none;overflow:hidden;cursor:default;`;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;display:block;';
    overlay.appendChild(canvas);
    container.appendChild(overlay);
    this.overlay = overlay;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
    this.resize();
    // 触发淡入
    requestAnimationFrame(() => {
      overlay.style.opacity = '1';
    });
    window.addEventListener('resize', this.onResize);
    window.addEventListener('keydown', this.keyHandler, true);
    overlay.addEventListener('pointerdown', this.pointerHandler);
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObs = new ResizeObserver(() => this.resize());
      this.resizeObs.observe(overlay);
    }
  }

  private onResize = (): void => this.resize();

  private keyHandler = (e: KeyboardEvent): void => {
    if (this.done || e.ctrlKey || e.metaKey || e.altKey) return;
    e.stopPropagation();
    this.onKey?.(e);
  };

  private pointerHandler = (e: PointerEvent): void => {
    if (this.done) return;
    this.onPointer?.(e);
  };

  private resize(): void {
    const rect = this.overlay.getBoundingClientRect();
    this.W = Math.max(1, Math.round(rect.width));
    this.H = Math.max(1, Math.round(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.canvas.width = Math.round(this.W * this.dpr);
    this.canvas.height = Math.round(this.H * this.dpr);
  }

  run(draw: DrawFn): Promise<void> {
    this.draw = draw;
    return new Promise<void>((resolve) => {
      this.resolveFn = resolve;
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    });
  }

  /** 温柔加速（用于轻触/按键跳快） */
  accelerate(rate: number): void {
    this.targetRate = Math.max(this.targetRate, rate);
  }

  /** 开始整体淡出为全黑；完成后 resolve */
  finish(outMs = 900): void {
    if (this.outStart >= 0 || this.done) return;
    this.outStart = performance.now();
    this.outMs = Math.max(200, outMs);
  }

  get finishing(): boolean {
    return this.outStart >= 0;
  }

  private frame = (now: number): void => {
    if (this.done) return;
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.realT += dt;
    this.rate += (this.targetRate - this.rate) * (1 - Math.exp(-dt / 0.45));
    this.t += dt * this.rate;

    const { ctx, W, H, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    this.draw?.(this, ctx, W, H, this.t, now);

    if (this.outStart >= 0) {
      const p = clamp((now - this.outStart) / this.outMs, 0, 1);
      ctx.globalAlpha = smooth(p);
      ctx.fillStyle = BG;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
      if (p >= 1) this.complete();
    }
  };

  private teardownListeners(): void {
    window.removeEventListener('resize', this.onResize);
    window.removeEventListener('keydown', this.keyHandler, true);
    this.overlay.removeEventListener('pointerdown', this.pointerHandler);
    this.resizeObs?.disconnect();
    this.resizeObs = null;
  }

  private complete(): void {
    if (this.done) return;
    this.done = true;
    cancelAnimationFrame(this.raf);
    this.teardownListeners();
    const resolve = this.resolveFn;
    this.resolveFn = null;
    resolve?.();
    // 画面已全黑：覆盖层柔和淡出后移除
    const ov = this.overlay;
    ov.style.pointerEvents = 'none';
    ov.style.transition = 'opacity 700ms ease';
    requestAnimationFrame(() => {
      ov.style.opacity = '0';
    });
    window.setTimeout(() => this.removeNow(), 800);
  }

  /** 立即终止（不淡出） */
  cancel(): void {
    if (!this.done) {
      this.done = true;
      cancelAnimationFrame(this.raf);
      this.teardownListeners();
      const resolve = this.resolveFn;
      this.resolveFn = null;
      resolve?.();
    }
    this.removeNow();
  }

  private removeNow(): void {
    this.overlay.remove();
    if (this.prevPosition !== null) {
      this.container.style.position = this.prevPosition;
      this.prevPosition = null;
    }
  }
}

// ───────────────────────── 绘制辅助 ─────────────────────────

function wrapLines(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  if (ctx.measureText(text).width <= maxW) return [text];
  const chars = Array.from(text);
  const lines: string[] = [];
  let cur = '';
  for (const ch of chars) {
    if (cur && ctx.measureText(cur + ch).width > maxW) {
      lines.push(cur);
      cur = ch;
    } else cur += ch;
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawText(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  size: number,
  alpha: number,
  W: number,
  glow = true,
): void {
  if (alpha <= 0.004) return;
  ctx.save();
  ctx.font = `300 ${size}px ${FONT}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  (ctx as unknown as { letterSpacing?: string }).letterSpacing = `${Math.round(size * 0.12)}px`;
  const lines = wrapLines(ctx, text, W * 0.84);
  const lh = size * 1.7;
  const y0 = cy - ((lines.length - 1) * lh) / 2;
  ctx.globalAlpha = clamp(alpha, 0, 1);
  if (glow) {
    ctx.shadowColor = `rgba(${GLOW},0.45)`;
    ctx.shadowBlur = size * 0.5;
  }
  ctx.fillStyle = `rgb(${GLOW})`;
  for (let i = 0; i < lines.length; i++) ctx.fillText(lines[i], cx, y0 + i * lh);
  ctx.restore();
}

function ballRadius(W: number, H: number): number {
  return clamp(Math.min(W, H) * 0.036, 13, 24);
}

interface BarkLine {
  u: number;
  y0: number;
  len: number;
  a: number;
  w: number;
}

const BARK: BarkLine[] = (() => {
  let s = 424242;
  const rnd = (): number => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
  const out: BarkLine[] = [];
  for (let i = 0; i < 170; i++) {
    out.push({ u: (rnd() - 0.5) * 1.9, y0: rnd() * 5600, len: 80 + rnd() * 420, a: 0.04 + rnd() * 0.08, w: 0.6 + rnd() * 0.7 });
  }
  return out;
})();

interface TreeSceneOpts {
  /** 地面在屏幕上的 y（可超出屏幕） */
  groundY: number;
  half: number;
  t: number;
  shiver: number;
  /** 门开合 0..1 */
  door: number;
  doorPulse: number;
  /** 是否绘制门 */
  showDoor: boolean;
}

/** 极简参天巨树：轮廓 + 竖向暗纹，向上没入黑暗 */
function drawTreeScene(ctx: CanvasRenderingContext2D, W: number, H: number, o: TreeSceneOpts): void {
  const cx = W / 2;
  const { groundY: gY, half, t } = o;
  ctx.save();
  if (o.shiver > 0) {
    ctx.translate(Math.sin(t * 31) * o.shiver + Math.sin(t * 17.3) * o.shiver * 0.6, 0);
  }

  // 地面
  if (gY < H) {
    const g = ctx.createLinearGradient(0, gY, 0, H);
    g.addColorStop(0, `rgba(${GLOW},0.04)`);
    g.addColorStop(1, `rgba(${GLOW},0.012)`);
    ctx.fillStyle = g;
    ctx.fillRect(-20, gY, W + 40, H - gY + 20);
    ctx.strokeStyle = `rgba(${GLOW},0.07)`;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-20, gY + 0.5);
    ctx.lineTo(W + 20, gY + 0.5);
    ctx.stroke();
  }

  // 树干
  const trunkGrad = ctx.createLinearGradient(cx - half * 2, 0, cx + half * 2, 0);
  trunkGrad.addColorStop(0, '#0e0f10');
  trunkGrad.addColorStop(0.5, '#17181b');
  trunkGrad.addColorStop(1, '#0e0f10');
  ctx.fillStyle = trunkGrad;
  ctx.beginPath();
  const bottom = Math.min(gY, H + 30);
  const rootsVisible = gY < H + H * 0.2;
  ctx.moveTo(cx - half * 0.9, -30);
  if (rootsVisible) {
    ctx.lineTo(cx - half * 1.0, gY - half * 1.6);
    ctx.bezierCurveTo(cx - half * 1.05, gY - half * 0.5, cx - half * 1.5, gY - half * 0.1, cx - half * 2.4, gY + 4);
    ctx.lineTo(cx + half * 2.4, gY + 4);
    ctx.bezierCurveTo(cx + half * 1.5, gY - half * 0.1, cx + half * 1.05, gY - half * 0.5, cx + half * 1.0, gY - half * 1.6);
  } else {
    ctx.lineTo(cx - half, bottom);
    ctx.lineTo(cx + half, bottom);
  }
  ctx.lineTo(cx + half * 0.9, -30);
  ctx.closePath();
  ctx.fill();
  ctx.strokeStyle = `rgba(${GLOW},0.05)`;
  ctx.lineWidth = 1;
  ctx.stroke();

  // 竖向暗纹
  ctx.lineCap = 'butt';
  const camOffset = gY; // 屏幕 y = gY - 世界高度
  for (const b of BARK) {
    const yBottom = camOffset - b.y0;
    const yTop = yBottom - b.len;
    if (yBottom < -10 || yTop > H + 10) continue;
    if (yBottom > gY - half * 0.2) continue;
    const x = cx + b.u * half * 0.88;
    ctx.strokeStyle = `rgba(${GLOW},${b.a})`;
    ctx.lineWidth = b.w;
    ctx.beginPath();
    ctx.moveTo(x, yBottom);
    ctx.lineTo(x + Math.sin(b.y0) * 3, yTop);
    ctx.stroke();
  }

  // 高处的粗枝（看不到顶）
  ctx.lineCap = 'round';
  const branchHeights = [H * 1.5, H * 2.3, H * 3.2];
  for (let i = 0; i < branchHeights.length; i++) {
    const by = gY - branchHeights[i];
    if (by < -H * 0.4 || by > H + 200) continue;
    const side = i % 2 === 0 ? -1 : 1;
    ctx.strokeStyle = '#131416';
    ctx.lineWidth = half * (0.32 - i * 0.06);
    ctx.beginPath();
    ctx.moveTo(cx + side * half * 0.8, by + half * 0.3);
    ctx.quadraticCurveTo(cx + side * half * 2.2, by - half * 0.2, cx + side * half * 3.6, by - half * 1.2);
    ctx.stroke();
  }

  // 门
  if (o.showDoor && gY > -200 && gY < H + 400) {
    const dw = half * 0.62;
    const dh = dw * 1.75;
    const x0 = cx - dw / 2;
    const path = (): void => {
      ctx.beginPath();
      ctx.moveTo(x0, gY);
      ctx.lineTo(x0, gY - dh + dw / 2);
      ctx.arc(cx, gY - dh + dw / 2, dw / 2, Math.PI, 0);
      ctx.lineTo(x0 + dw, gY);
      ctx.closePath();
    };
    // 外溢微光
    const glowR = dh * (1.2 + 0.8 * o.door);
    const gg = ctx.createRadialGradient(cx, gY - dh * 0.4, 0, cx, gY - dh * 0.4, glowR);
    gg.addColorStop(0, `rgba(${GLOW},${0.05 + 0.04 * o.doorPulse + 0.2 * o.door})`);
    gg.addColorStop(1, `rgba(${GLOW},0)`);
    ctx.fillStyle = gg;
    ctx.fillRect(cx - glowR, gY - dh * 0.4 - glowR, glowR * 2, glowR * 2);

    path();
    ctx.fillStyle = `rgba(${GLOW},${0.02 + 0.015 * o.doorPulse})`;
    ctx.fill();
    ctx.strokeStyle = `rgba(${GLOW},${0.16 + 0.08 * o.doorPulse})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();

    if (o.door > 0.001) {
      ctx.save();
      path();
      ctx.clip();
      const slit = dw * smooth(o.door);
      const lg = ctx.createLinearGradient(0, gY - dh, 0, gY);
      lg.addColorStop(0, `rgba(${GLOW},${0.55 * o.door})`);
      lg.addColorStop(1, `rgba(${GLOW},${0.85 * o.door})`);
      ctx.fillStyle = lg;
      ctx.fillRect(cx - slit / 2, gY - dh, slit, dh);
      ctx.restore();
    }
  }
  ctx.restore();

  // 向上没入黑暗
  const fade = ctx.createLinearGradient(0, 0, 0, H * 0.55);
  fade.addColorStop(0, 'rgba(11,11,12,0.92)');
  fade.addColorStop(1, 'rgba(11,11,12,0)');
  ctx.fillStyle = fade;
  ctx.fillRect(0, 0, W, H * 0.55);
}

// ───────────────────────── 播放器 ─────────────────────────

export class OPPlayer {
  private stage: Stage | null = null;

  /** 立即终止当前演出（Promise 会 resolve） */
  cancel(): void {
    this.stage?.cancel();
    this.stage = null;
  }

  destroy(): void {
    this.cancel();
  }

  private begin(container: HTMLElement, fadeInMs: number): Stage {
    this.cancel();
    const st = new Stage(container, fadeInMs);
    this.stage = st;
    return st;
  }

  // ───────────── 开场 OP（约 11–12 秒） ─────────────

  playOpening(
    container: HTMLElement,
    options: { lineText: string; captionsEnabled: boolean; sound: SoundEngine },
  ): Promise<void> {
    const st = this.begin(container, 600);
    const { sound, lineText, captionsEnabled } = options;
    sound.unlock();

    const T = {
      ballIn: 1.2,
      panUp0: 1.2,
      panUp1: 3.8,
      voice: 4.0,
      hold1: 5.2,
      panDown1: 6.3,
      hop0: 6.3,
      hop1: 7.5,
      walk0: 7.5,
      walk1: 9.5,
      open0: 9.5,
      open1: 10.3,
      end: 11.3,
    };
    let toneDone = false;
    let voiceDone = false;

    const skip = (): void => {
      if (st.realT > 2) st.accelerate(2.6);
    };
    st.onPointer = skip;
    st.onKey = (e) => {
      if (e.key === 'Tab' || e.key.startsWith('F')) return;
      skip();
    };

    const p = st.run((s, ctx, W, H, t, now) => {
      if (!toneDone && t > 0.1) {
        toneDone = true;
        sound.playOpeningTone();
      }
      if (!voiceDone && t >= T.voice) {
        voiceDone = true;
        sound.playVoiceWhisper(lineText);
      }

      const half = clamp(Math.min(W, H) * 0.2, 64, 150);
      const R = ballRadius(W, H);
      const baseGround = H * 0.72;
      const panMax = H * 1.35;

      // 镜头：上摇 → 停留 → 回落
      let cam = 0;
      if (t >= T.panUp0 && t < T.hold1) cam = easeInOut((t - T.panUp0) / (T.panUp1 - T.panUp0)) * panMax;
      else if (t >= T.hold1) cam = (1 - easeInOut((t - T.hold1) / (T.panDown1 - T.hold1))) * panMax;
      if (t >= T.panUp1 && t < T.hold1) cam = panMax + Math.sin((t - T.panUp1) * 0.9) * 4; // 微微呼吸
      const gY = baseGround + cam;

      // 树影震颤：画外音时（关闭文字稿时更明显）
      const voiceEnv = ramp(t, T.voice, T.voice + 0.4) * (1 - ramp(t, T.voice + 1.6, T.voice + 2.4));
      const shiver = voiceEnv * (captionsEnabled ? 0.9 : 1.8);

      // 门
      const doorOpen = ramp(t, T.open0, T.open1);
      const pulse = 0.5 + 0.5 * Math.sin(now / 1100);

      // 终场：画面整体下压
      const endP = ramp(t, T.open1, T.end);
      ctx.save();
      if (endP > 0) {
        const scale = 1 + 0.06 * endP;
        ctx.translate(W / 2, H * 0.6 + H * 0.1 * endP);
        ctx.scale(scale, scale);
        ctx.translate(-W / 2, -H * 0.6);
      }
      drawTreeScene(ctx, W, H, { groundY: gY, half, t, shiver, door: doorOpen, doorPulse: pulse, showDoor: true });

      // 毛球
      const bx0 = -Math.min(W * 0.38, half * 3.4);
      let bx = bx0;
      let bh = 0;
      let intensity = ramp(t, 0.1, T.ballIn + 0.4);
      let scaleBall = 1;
      let squashY = 1;
      let squashX = 1;
      const hopH = Math.min(H * 0.075, 64);
      if (t >= T.hop0 && t < T.hop1) {
        const u = (t - T.hop0) / (T.hop1 - T.hop0);
        const k = u * 2;
        const f = k - Math.floor(k);
        bh = hopH * Math.sin(Math.PI * f);
      } else if (t >= T.walk0 && t < T.walk1) {
        const u = (t - T.walk0) / (T.walk1 - T.walk0);
        bx = bx0 * (1 - easeInOut(u));
        bh = hopH * 0.45 * Math.abs(Math.sin(Math.PI * 4 * u));
      } else if (t >= T.walk1) {
        bx = 0;
        const u = ramp(t, T.open0 + 0.3, T.open1 + 0.2);
        scaleBall = 1 - 0.3 * u;
        intensity *= 1 - 0.45 * u;
      }
      // 抬头：画外音附近毛球微亮
      if (t >= T.panUp1) intensity *= 1 + 0.12 * ramp(t, T.panDown1 - 0.5, T.panDown1 + 0.3) * (1 - ramp(t, T.hop1, T.walk0));
      const air = clamp(bh / hopH, 0, 1);
      squashY = 1 + 0.07 * air - 0.1 * Math.pow(1 - air, 6);
      squashX = 1 - 0.05 * air + 0.07 * Math.pow(1 - air, 6);
      const bScreenY = gY - R * 1.05 * scaleBall - bh;
      const bScreenX = W / 2 + bx;
      if (bScreenY > -R * 4 && bScreenY < H + R * 4) {
        drawFuzzball(ctx, bScreenX, bScreenY, R * scaleBall, now, { glowPx: 11, intensity, squashX, squashY });
      }
      ctx.restore();

      // 字幕（仅开启文字稿时）
      if (captionsEnabled) {
        const a = ramp(t, T.voice + 0.1, T.voice + 0.9) * (1 - ramp(t, T.voice + 2.0, T.voice + 2.9));
        drawText(ctx, lineText, W / 2, H * 0.46, clamp(W * 0.045, 18, 30), a * 0.55, W);
      }

      if (t >= T.end) s.finish(700);
    });
    return p;
  }

  // ───────────── 间隔 OP（约 5 秒 + 等待轻触） ─────────────

  playInterval(container: HTMLElement, options: { questionText: string; sound: SoundEngine }): Promise<void> {
    const st = this.begin(container, 900);
    const { sound, questionText } = options;
    sound.unlock();
    let toneDone = false;
    let voiceDone = false;

    const proceed = (): void => {
      if (st.t < 1.9 || st.finishing) return;
      st.finish(900);
    };
    st.onPointer = proceed;
    st.onKey = (e) => {
      if (e.key === 'Enter' || e.key === ' ' || e.key === 'Spacebar' || e.key.startsWith('Arrow')) {
        e.preventDefault();
        proceed();
      }
    };

    return st.run((_s, ctx, W, H, t, now) => {
      if (!toneDone && t > 0.1) {
        toneDone = true;
        sound.playIntervalTone();
      }
      if (!voiceDone && t > 1.5) {
        voiceDone = true;
        sound.playVoiceWhisper(questionText);
      }
      const cx = W / 2;
      const R = ballRadius(W, H);
      const by = H * 0.74;

      // 向上的极细微光
      const beamH = ramp(t, 0.4, 2.0) * H * 0.24;
      if (beamH > 1) {
        const g = ctx.createLinearGradient(0, by - R, 0, by - R - beamH);
        g.addColorStop(0, `rgba(${GLOW},0.5)`);
        g.addColorStop(1, `rgba(${GLOW},0)`);
        ctx.fillStyle = g;
        ctx.fillRect(cx - 0.5, by - R - beamH, 1, beamH);
        const g2 = ctx.createLinearGradient(0, by - R, 0, by - R - beamH);
        g2.addColorStop(0, `rgba(${GLOW},0.08)`);
        g2.addColorStop(1, `rgba(${GLOW},0)`);
        ctx.fillStyle = g2;
        ctx.fillRect(cx - 4, by - R - beamH, 8, beamH);
      }

      drawFuzzball(ctx, cx, by, R, now, { glowPx: 11, intensity: ramp(t, 0.1, 1.2) });

      // 质问句
      const size = clamp(W * 0.05, 19, 32);
      drawText(ctx, questionText, cx, H * 0.4, size, ramp(t, 1.4, 2.7), W);

      // 轻触继续（极淡，缓慢呼吸）
      const hintA = ramp(t, 3.2, 4.4) * (0.2 + 0.1 * Math.sin(now / 900));
      drawText(ctx, '轻触继续', cx, H * 0.9, clamp(W * 0.03, 13, 16), hintA, W, false);
    });
  }

  // ───────────── 终局 OP（树顶 · 三问 · 点亮星辰） ─────────────

  playEnding(container: HTMLElement, options: { questions: string[]; sound: SoundEngine }): Promise<void> {
    const st = this.begin(container, 1200);
    const { sound } = options;
    const questions = options.questions.slice(0, 3);
    sound.unlock();

    const FIRST = 2.6;
    const SLOT = 6.8; // 淡入 1.2 + 停留 4 + 淡出 1.2 + 间隙 0.4
    const qEnd = questions.length > 0 ? FIRST + (questions.length - 1) * SLOT + 6.4 : 1.8;
    const riseStart = qEnd + 0.8;
    const touch = riseStart + 3.4;
    const bloomEnd = touch + 3.1;
    const starsFrom = touch + 1.5;
    const autoEnd = starsFrom + 6.5;
    const canTapAfter = starsFrom + 2.5;

    const questionVoiced = new Set<number>();
    let starlightDone = false;
    let toneDone = false;

    const onTap = (): void => {
      if (st.finishing) return;
      if (st.t >= canTapAfter) {
        st.finish(1200);
      } else if (st.realT > 3) {
        st.accelerate(2.2);
      }
    };
    st.onPointer = onTap;
    st.onKey = (e) => {
      if (e.key === 'Tab' || e.key.startsWith('F')) return;
      onTap();
    };

    // 背景星（确定性）
    const stars: Array<{ x: number; y: number; r: number; a: number; ph: number }> = [];
    {
      let s = 1357;
      const rnd = (): number => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
      };
      for (let i = 0; i < 90; i++) stars.push({ x: rnd(), y: rnd() * 0.85, r: 0.5 + rnd() * 1.2, a: 0.25 + rnd() * 0.5, ph: rnd() * 6.28 });
    }

    return st.run((s, ctx, W, H, t, now) => {
      if (!toneDone && t > 0.1) {
        toneDone = true;
        sound.playOpeningTone();
      }
      questions.forEach((q, i) => {
        if (!questionVoiced.has(i) && t >= FIRST + i * SLOT) {
          questionVoiced.add(i);
          sound.playVoiceWhisper(q);
        }
      });
      if (!starlightDone && t >= touch) {
        starlightDone = true;
        sound.playEndingStarlight();
      }

      const cx = W / 2;
      const R = ballRadius(W, H);
      const worldFade = 1 - 0.62 * ramp(t, starsFrom, starsFrom + 2.5);
      const sceneIn = ramp(t, 0.2, 1.8);

      // 镜头缓慢推近
      const zoom = 1 + 0.38 * easeInOut(t / touch);
      const pivotY = H * 0.5;

      const starX = cx;
      const starY = H * 0.2;
      const platY = H * 0.78;
      const rise = easeInOut((t - riseStart) / (touch - riseStart));
      const ballY = platY - R * 1.1 + (starY + R * 0.2 - (platY - R * 1.1)) * rise;

      ctx.save();
      ctx.translate(cx, pivotY);
      ctx.scale(zoom, zoom);
      ctx.translate(-cx, -pivotY);

      // 树顶平台与下方枝干
      ctx.globalAlpha = sceneIn * worldFade;
      const pw = Math.min(W * 0.42, 340);
      const trunkG = ctx.createLinearGradient(0, platY, 0, H * 1.2);
      trunkG.addColorStop(0, '#17181b');
      trunkG.addColorStop(1, 'rgba(11,11,12,0)');
      ctx.fillStyle = trunkG;
      ctx.beginPath();
      ctx.moveTo(cx - pw * 0.18, platY);
      ctx.lineTo(cx - pw * 0.3, H * 1.2);
      ctx.lineTo(cx + pw * 0.3, H * 1.2);
      ctx.lineTo(cx + pw * 0.18, platY);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#16171a';
      ctx.beginPath();
      ctx.ellipse(cx, platY + 3, pw, 13, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(${GLOW},0.08)`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.ellipse(cx, platY + 3, pw, 13, 0, Math.PI * 1.02, Math.PI * 1.98);
      ctx.stroke();
      // 叶缘微簇
      ctx.fillStyle = '#131416';
      for (let i = 0; i < 14; i++) {
        const u = (i / 13) * 2 - 1;
        const x = cx + u * pw * 0.96;
        const r = 5 + 4 * Math.abs(Math.sin(i * 2.3));
        ctx.beginPath();
        ctx.arc(x, platY + 3 - 8 * Math.sqrt(1 - u * u) + 2, r, 0, Math.PI * 2);
        ctx.fill();
      }
      // 竖向暗纹
      ctx.strokeStyle = `rgba(${GLOW},0.05)`;
      for (let i = 0; i < 9; i++) {
        const u = (i / 8 - 0.5) * 0.5 * pw;
        ctx.beginPath();
        ctx.moveTo(cx + u * 0.6, platY + 30);
        ctx.lineTo(cx + u, H * 1.1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // 毛球
      const afterTouch = ramp(t, touch, touch + 1.2);
      drawFuzzball(ctx, cx, ballY, R, now, { glowPx: 11, intensity: sceneIn * (1 - 0.55 * afterTouch) });

      // 星点：几乎看不见 → 触碰后点亮
      const twinkle = 0.7 + 0.3 * Math.sin(now / 700);
      const faint = 0.1 * twinkle * sceneIn;
      ctx.fillStyle = `rgba(${GLOW},${faint})`;
      ctx.beginPath();
      ctx.arc(starX, starY, 1.1, 0, Math.PI * 2);
      ctx.fill();
      const lit = ramp(t, touch, touch + 1.4);
      if (lit > 0.001) {
        const sr = (18 + 70 * lit) * (1 + 0.04 * Math.sin(now / 900));
        const g = ctx.createRadialGradient(starX, starY, 0, starX, starY, sr);
        g.addColorStop(0, `rgba(${GLOW},${0.95 * lit})`);
        g.addColorStop(0.15, `rgba(${GLOW},${0.5 * lit})`);
        g.addColorStop(0.5, `rgba(${GLOW},${0.12 * lit})`);
        g.addColorStop(1, `rgba(${GLOW},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(starX, starY, sr, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();

      // 柔和冷白铺展（≈1.5 秒，缓入缓出，不刺眼）
      const spread = ramp(t, touch, touch + 0.9) * (1 - ramp(t, touch + 1.5, bloomEnd));
      if (spread > 0.001) {
        const maxR = Math.hypot(W, H);
        const r = maxR * (0.15 + 0.85 * ramp(t, touch, touch + 1.2));
        const sy = (starY - pivotY) * zoom + pivotY;
        const g = ctx.createRadialGradient(cx, sy, 0, cx, sy, r);
        g.addColorStop(0, `rgba(${GLOW},${0.85 * spread})`);
        g.addColorStop(0.45, `rgba(${GLOW},${0.55 * spread})`);
        g.addColorStop(1, `rgba(${GLOW},${0.28 * spread})`);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, W, H);
      }

      // 静谧星空
      const sa = ramp(t, starsFrom, starsFrom + 2.5);
      if (sa > 0.001) {
        for (const p of stars) {
          const tw = 0.6 + 0.4 * Math.sin(now / 1300 + p.ph);
          ctx.fillStyle = `rgba(${GLOW},${p.a * tw * sa * 0.8})`;
          ctx.beginPath();
          ctx.arc(p.x * W, p.y * H, p.r, 0, Math.PI * 2);
          ctx.fill();
        }
        // 终星常亮
        const sy = (starY - pivotY) * zoom + pivotY;
        const g = ctx.createRadialGradient(cx, sy, 0, cx, sy, 90);
        g.addColorStop(0, `rgba(${GLOW},${0.75 * sa})`);
        g.addColorStop(0.2, `rgba(${GLOW},${0.22 * sa})`);
        g.addColorStop(1, `rgba(${GLOW},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(cx, sy, 90, 0, Math.PI * 2);
        ctx.fill();
      }

      // 三问
      for (let i = 0; i < questions.length; i++) {
        const q0 = FIRST + i * SLOT;
        const a = ramp(t, q0, q0 + 1.2) * (1 - ramp(t, q0 + 5.2, q0 + 6.4));
        if (a > 0.001) drawText(ctx, questions[i], cx, H * 0.42, clamp(W * 0.047, 18, 30), a, W);
      }

      if (t >= autoEnd) s.finish(1200);
    });
  }
}
