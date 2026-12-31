/**
 * 主界面底层：极淡的参天巨树剪影 + 竖向树皮暗纹 + 稀疏缓慢上浮的冷白微光絮片。
 * 严格纯黑底 #0B0B0C，无彩色。
 */

const BG = '#0B0B0C';
const GLOW = '#F2F6FF';
const TREE_OPACITY = 0.06;

interface Flake {
  x: number;
  y: number;
  vy: number;
  drift: number;
  phase: number;
  r: number;
  a: number;
}

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class TreeBackdrop {
  private root: HTMLDivElement | null = null;
  private treeCanvas: HTMLCanvasElement | null = null;
  private flakeCanvas: HTMLCanvasElement | null = null;
  private flakeCtx: CanvasRenderingContext2D | null = null;
  private container: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private raf = 0;
  private lastT = 0;
  private w = 0;
  private h = 0;
  private dpr = 1;
  private flakes: Flake[] = [];
  private prevPosition: string | null = null;
  private onWinResize = (): void => this.resize();

  mount(container: HTMLElement): void {
    if (this.root) this.destroy();
    this.container = container;
    if (getComputedStyle(container).position === 'static') {
      this.prevPosition = container.style.position;
      container.style.position = 'relative';
    }

    const root = document.createElement('div');
    root.setAttribute('aria-hidden', 'true');
    root.style.cssText = `position:absolute;inset:0;z-index:0;pointer-events:none;overflow:hidden;background:${BG};`;

    const tree = document.createElement('canvas');
    tree.style.cssText = `position:absolute;inset:0;width:100%;height:100%;opacity:${TREE_OPACITY};`;
    const flake = document.createElement('canvas');
    flake.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;';

    root.appendChild(tree);
    root.appendChild(flake);
    container.insertBefore(root, container.firstChild);

    this.root = root;
    this.treeCanvas = tree;
    this.flakeCanvas = flake;
    this.flakeCtx = flake.getContext('2d');

    this.resize();
    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => this.resize());
      this.resizeObserver.observe(container);
    }
    window.addEventListener('resize', this.onWinResize);
    this.lastT = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }

  destroy(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    window.removeEventListener('resize', this.onWinResize);
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.root?.remove();
    if (this.container && this.prevPosition !== null) this.container.style.position = this.prevPosition;
    this.prevPosition = null;
    this.root = null;
    this.treeCanvas = null;
    this.flakeCanvas = null;
    this.flakeCtx = null;
    this.container = null;
    this.flakes = [];
  }

  private resize(): void {
    if (!this.root || !this.treeCanvas || !this.flakeCanvas) return;
    const rect = this.root.getBoundingClientRect();
    const w = Math.max(1, Math.round(rect.width));
    const h = Math.max(1, Math.round(rect.height));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (w === this.w && h === this.h && dpr === this.dpr) return;
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    for (const c of [this.treeCanvas, this.flakeCanvas]) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
    }
    this.drawTree();
    this.seedFlakes();
  }

  // ───────────────────────── 巨树剪影（静态层） ─────────────────────────

  private drawTree(): void {
    const canvas = this.treeCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { w, h, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const rand = rng(20240607);

    const cx = w * 0.5;
    const baseY = h * 1.02;
    const baseW = Math.min(w * 0.34, h * 0.3, 360);
    const topW = baseW * 0.5;
    const forkY = h * 0.42;

    ctx.fillStyle = GLOW;
    ctx.strokeStyle = GLOW;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // 主干：根部外扩，向上微收
    ctx.beginPath();
    ctx.moveTo(cx - baseW * 1.35, baseY);
    ctx.bezierCurveTo(cx - baseW * 0.7, baseY - h * 0.03, cx - baseW * 0.55, baseY - h * 0.1, cx - baseW * 0.5, baseY - h * 0.2);
    ctx.bezierCurveTo(cx - baseW * 0.45, h * 0.62, cx - topW * 0.55, h * 0.52, cx - topW * 0.5, forkY);
    ctx.lineTo(cx + topW * 0.5, forkY);
    ctx.bezierCurveTo(cx + topW * 0.55, h * 0.52, cx + baseW * 0.45, h * 0.62, cx + baseW * 0.5, baseY - h * 0.2);
    ctx.bezierCurveTo(cx + baseW * 0.55, baseY - h * 0.1, cx + baseW * 0.7, baseY - h * 0.03, cx + baseW * 1.35, baseY);
    ctx.closePath();
    ctx.fill();

    // 地面盘根
    for (let i = 0; i < 6; i++) {
      const side = i % 2 === 0 ? -1 : 1;
      const spread = baseW * (0.9 + rand() * 1.6);
      const y0 = baseY - h * (0.05 + rand() * 0.04);
      ctx.lineWidth = baseW * (0.1 + rand() * 0.1);
      ctx.beginPath();
      ctx.moveTo(cx + side * baseW * 0.45, y0);
      ctx.quadraticCurveTo(cx + side * spread * 0.7, y0 + h * 0.01, cx + side * spread * 1.3, baseY + h * 0.02);
      ctx.stroke();
    }

    // 向上分叉的巨枝（逐级变细，延伸出画面）
    const branch = (x: number, y: number, ang: number, len: number, wd: number, depth: number): void => {
      if (depth <= 0 || wd < 0.6) return;
      const bend = (rand() - 0.5) * 0.5;
      const x2 = x + Math.cos(ang + bend) * len;
      const y2 = y + Math.sin(ang + bend) * len;
      ctx.lineWidth = wd;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.quadraticCurveTo(x + Math.cos(ang) * len * 0.55, y + Math.sin(ang) * len * 0.55, x2, y2);
      ctx.stroke();
      const kids = depth > 3 ? 2 : rand() < 0.65 ? 2 : 3;
      for (let k = 0; k < kids; k++) {
        const t = k / (kids - 1) - 0.5;
        const na = ang + t * (0.9 + rand() * 0.5) + (rand() - 0.5) * 0.25;
        branch(x2, y2, na, len * (0.68 + rand() * 0.12), wd * 0.66, depth - 1);
      }
    };
    const unit = Math.min(h * 0.26, w * 0.34);
    branch(cx - topW * 0.3, forkY + 6, -Math.PI / 2 - 0.45, unit * 1.1, topW * 0.55, 6);
    branch(cx + topW * 0.3, forkY + 6, -Math.PI / 2 + 0.45, unit * 1.1, topW * 0.55, 6);
    branch(cx, forkY + 6, -Math.PI / 2 + (rand() - 0.5) * 0.2, unit * 1.3, topW * 0.5, 6);
    // 两条低位粗侧枝
    branch(cx - topW * 0.5, h * 0.55, -Math.PI / 2 - 1.15, unit * 0.9, topW * 0.3, 5);
    branch(cx + topW * 0.5, h * 0.6, -Math.PI / 2 + 1.2, unit * 0.9, topW * 0.3, 5);

    // 竖向极细树皮暗纹：从剪影中“抠出”细线
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = 'butt';
    const lines = 46;
    for (let i = 0; i < lines; i++) {
      const u = (rand() - 0.5) * 2; // -1..1
      const yTop = forkY + rand() * (baseY - forkY) * 0.85;
      const len = h * (0.06 + rand() * 0.22);
      const prog = Math.min(1, Math.max(0, (yTop - forkY) / (baseY - forkY)));
      const half = (topW * 0.5 + (baseW * 0.5 - topW * 0.5) * prog) * 0.92;
      const x = cx + u * half;
      ctx.globalAlpha = 0.35 + rand() * 0.4;
      ctx.lineWidth = 0.6 + rand() * 0.6;
      ctx.beginPath();
      ctx.moveTo(x, yTop);
      ctx.bezierCurveTo(x + (rand() - 0.5) * 6, yTop + len * 0.3, x + (rand() - 0.5) * 6, yTop + len * 0.7, x + (rand() - 0.5) * 5, yTop + len);
      ctx.stroke();
    }
    ctx.restore();

    // 顶部逐渐没入黑暗
    const g = ctx.createLinearGradient(0, 0, 0, h * 0.35);
    g.addColorStop(0, 'rgba(0,0,0,0.6)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h * 0.35);
    ctx.restore();
  }

  // ───────────────────────── 絮片（动态层） ─────────────────────────

  private seedFlakes(): void {
    const area = this.w * this.h;
    const count = Math.max(8, Math.min(22, Math.round(area / 52000)));
    const rand = rng(7919 + count);
    this.flakes = [];
    for (let i = 0; i < count; i++) {
      this.flakes.push(this.makeFlake(rand, true));
    }
  }

  private makeFlake(rand: () => number, anywhere: boolean): Flake {
    return {
      x: rand() * this.w,
      y: anywhere ? rand() * this.h : this.h + 10 + rand() * 40,
      vy: 5 + rand() * 9,
      drift: 4 + rand() * 8,
      phase: rand() * Math.PI * 2,
      r: 0.8 + rand() * 1.6,
      a: 0.1 + rand() * 0.2,
    };
  }

  private frame = (now: number): void => {
    this.raf = requestAnimationFrame(this.frame);
    const ctx = this.flakeCtx;
    if (!ctx || document.hidden) {
      this.lastT = now;
      return;
    }
    const dt = Math.min(0.1, (now - this.lastT) / 1000);
    this.lastT = now;
    const { w, h, dpr } = this;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const t = now / 1000;
    for (let i = 0; i < this.flakes.length; i++) {
      const f = this.flakes[i];
      f.y -= f.vy * dt;
      const x = f.x + Math.sin(t * 0.25 + f.phase) * f.drift;
      if (f.y < -12) {
        this.flakes[i] = this.makeFlake(Math.random, false);
        continue;
      }
      // 上下边缘淡入淡出
      const edge = Math.min(1, Math.max(0, Math.min(f.y + 10, h - f.y + 10) / (h * 0.18)));
      const tw = 0.7 + 0.3 * Math.sin(t * 0.8 + f.phase * 2);
      const alpha = f.a * edge * tw;
      if (alpha <= 0.003) continue;
      const g = ctx.createRadialGradient(x, f.y, 0, x, f.y, f.r * 4.5);
      g.addColorStop(0, `rgba(242,246,255,${alpha})`);
      g.addColorStop(0.35, `rgba(242,246,255,${alpha * 0.35})`);
      g.addColorStop(1, 'rgba(242,246,255,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, f.y, f.r * 4.5, 0, Math.PI * 2);
      ctx.fill();
    }
  };
}
