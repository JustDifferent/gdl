import type { CompactReplayLevel } from '../types/game';
import { decodeRLE } from '../core/rle';

type Speed = 0.5 | 1 | 3 | 10;
const VISION = 3; // cross of 13 cells: centre + 3 each direction

export class ReplayCanvas {
  onStepChange?: (stepIndex: number, totalSteps: number) => void;
  onPlayStateChange?: (playing: boolean) => void;

  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private level: CompactReplayLevel | null = null;
  private grid: ArrayLike<number> = [];
  private points: { x: number; y: number; ts: number }[] = [];
  private step = 0;
  private playing = false;
  private speed: Speed = 1;
  private raf = 0;
  private lastFrame = 0;
  private acc = 0;
  private ro: ResizeObserver | null = null;

  mount(container: HTMLElement): void {
    this.canvas = document.createElement('canvas');
    container.appendChild(this.canvas);
    this.ctx = this.canvas.getContext('2d');
    this.ro = new ResizeObserver(() => this.resize());
    this.ro.observe(container);
    this.resize();
  }

  loadLevel(level: CompactReplayLevel): void {
    this.pause();
    this.level = level;
    this.grid = decodeRLE(level.mapRLE, level.width * level.height);
    const first = level.trail[0];
    const startsAtEntrance =
      first && first.x === level.entrance.x && first.y === level.entrance.y;
    this.points = startsAtEntrance
      ? [...level.trail]
      : [{ x: level.entrance.x, y: level.entrance.y, ts: 0 }, ...level.trail];
    this.step = 0;
    this.draw();
    this.emitStep();
  }

  play(): void {
    if (!this.level || this.playing) return;
    if (this.step >= this.points.length - 1) this.step = 0;
    this.playing = true;
    this.lastFrame = performance.now();
    this.acc = 0;
    this.onPlayStateChange?.(true);
    this.raf = requestAnimationFrame(this.tick);
  }

  pause(): void {
    if (!this.playing) return;
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.onPlayStateChange?.(false);
  }

  setSpeed(speed: Speed): void { this.speed = speed; }

  seekToStep(stepIndex: number): void {
    const max = Math.max(0, this.points.length - 1);
    this.step = Math.min(max, Math.max(0, Math.floor(stepIndex)));
    this.draw();
    this.emitStep();
  }

  isPlaying(): boolean { return this.playing; }

  destroy(): void {
    this.pause();
    this.ro?.disconnect();
    this.canvas?.remove();
    this.canvas = null;
    this.ctx = null;
    this.onStepChange = undefined;
    this.onPlayStateChange = undefined;
  }

  private emitStep() {
    this.onStepChange?.(this.step, Math.max(0, this.points.length - 1));
  }

  private tick = (now: number) => {
    if (!this.playing) return;
    const dt = now - this.lastFrame;
    this.lastFrame = now;
    this.acc += dt * this.speed;
    // Step by recorded timestamps, clamped to readable pace (80..400ms/step at 1x).
    let advanced = false;
    for (;;) {
      if (this.step >= this.points.length - 1) break;
      const real = this.points[this.step + 1].ts - this.points[this.step].ts;
      const need = Math.min(400, Math.max(80, real));
      if (this.acc < need) break;
      this.acc -= need;
      this.step++;
      advanced = true;
    }
    if (advanced) { this.draw(); this.emitStep(); }
    if (this.step >= this.points.length - 1) { this.pause(); return; }
    this.raf = requestAnimationFrame(this.tick);
  };

  private resize() {
    if (!this.canvas || !this.canvas.parentElement) return;
    const r = this.canvas.parentElement.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.max(1, Math.floor(r.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(r.height * dpr));
    this.draw();
  }

  private isWall(x: number, y: number): boolean {
    const l = this.level!;
    if (x < 0 || y < 0 || x >= l.width || y >= l.height) return true;
    const v = this.grid[y * l.width + x];
    return v === 1 || v === 4;
  }

  private draw() {
    const c = this.ctx, cv = this.canvas, l = this.level;
    if (!c || !cv) return;
    c.fillStyle = '#000';
    c.fillRect(0, 0, cv.width, cv.height);
    if (!l) return;
    const cs = Math.floor(Math.min(cv.width / l.width, cv.height / l.height));
    if (cs < 1) return;
    const ox = Math.floor((cv.width - cs * l.width) / 2);
    const oy = Math.floor((cv.height - cs * l.height) / 2);
    const cell = (x: number, y: number, color: string) => {
      c.fillStyle = color;
      c.fillRect(ox + x * cs, oy + y * cs, cs, cs);
    };

    // lit cells for a position (cross shaped, stops after first wall)
    const lit = (px: number, py: number, out: Set<number>) => {
      out.add(py * l.width + px);
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        for (let i = 1; i <= VISION; i++) {
          const x = px + dx * i, y = py + dy * i;
          if (x < 0 || y < 0 || x >= l.width || y >= l.height) break;
          out.add(y * l.width + x);
          if (this.isWall(x, y)) break;
        }
      }
    };

    const memory = new Set<number>();
    for (let i = 0; i < this.step; i++) lit(this.points[i].x, this.points[i].y, memory);
    const visited = new Set<number>();
    for (let i = 0; i <= this.step; i++) visited.add(this.points[i].y * l.width + this.points[i].x);
    const now = new Set<number>();
    const cur = this.points[this.step];
    lit(cur.x, cur.y, now);

    // faint memory (30% grey-black fog)
    memory.forEach((k) => {
      const x = k % l.width, y = (k / l.width) | 0;
      if (this.isWall(x, y)) cell(x, y, 'rgba(138,138,138,0.22)');
    });
    visited.forEach((k) => {
      const x = k % l.width, y = (k / l.width) | 0;
      cell(x, y, 'rgba(138,138,138,0.3)');
    });
    // currently lit walls and floor
    now.forEach((k) => {
      const x = k % l.width, y = (k / l.width) | 0;
      cell(x, y, this.isWall(x, y) ? 'rgba(242,246,255,0.85)' : 'rgba(242,246,255,0.10)');
    });
    // exit: natural, only visible when lit / visited
    const ek = l.exit.y * l.width + l.exit.x;
    if (now.has(ek) || visited.has(ek)) cell(l.exit.x, l.exit.y, 'rgba(242,246,255,0.35)');
    // fuzzball
    c.fillStyle = '#F2F6FF';
    c.shadowColor = '#F2F6FF';
    c.shadowBlur = cs;
    c.beginPath();
    c.arc(ox + (cur.x + 0.5) * cs, oy + (cur.y + 0.5) * cs, cs * 0.35, 0, Math.PI * 2);
    c.fill();
    c.shadowBlur = 0;
  }
}
