import type { GlobalEventMessage } from '../types/game';

const CHANNEL = 'dark-maze-global-events';
const MAX_PER_MIN = 3;

export class GlobalEventToastBus {
  private layer: HTMLElement | null = null;
  private channel: BroadcastChannel | null = null;
  private queue: GlobalEventMessage[] = [];
  private shownTimes: number[] = [];
  private showing = false;
  private suppressed = false;
  private timers = new Set<number>();
  private ambientTimer: number | null = null;
  private seen = new Set<string>();
  private uid = Math.random().toString(36).slice(2);

  mount(root: HTMLElement): void {
    if (this.layer) return;
    this.layer = document.createElement('div');
    this.layer.className = 'toast-layer';
    root.appendChild(this.layer);
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel(CHANNEL);
      this.channel.onmessage = (e: MessageEvent) => {
        const d = e.data;
        if (!d || d.from === this.uid || !d.msg) return;
        this.push({ ...(d.msg as GlobalEventMessage), isSelf: false });
      };
    }
  }

  destroy(): void {
    this.stopAmbientFeed();
    this.timers.forEach((t) => clearTimeout(t));
    this.timers.clear();
    this.channel?.close();
    this.channel = null;
    this.layer?.remove();
    this.layer = null;
    this.queue = [];
    this.showing = false;
  }

  push(msg: GlobalEventMessage): void {
    if (msg.isSelf) return;
    if (this.seen.has(msg.id)) return;
    this.seen.add(msg.id);
    if (this.seen.size > 200) this.seen.clear();
    const now = Date.now();
    this.shownTimes = this.shownTimes.filter((t) => now - t < 60000);
    if (this.shownTimes.length + this.queue.length >= MAX_PER_MIN) return;
    this.queue.push(msg);
    this.pump();
  }

  broadcastSelfEvent(type: 'clear' | 'reincarnate', text: string): void {
    const msg: GlobalEventMessage = {
      id: `${this.uid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      type, text, ts: Date.now(), isSelf: true,
    };
    this.channel?.postMessage({ from: this.uid, msg });
  }

  setSuppressed(suppressed: boolean): void {
    this.suppressed = suppressed;
    if (!suppressed) this.pump();
  }

  startAmbientFeed(pickText: (type: 'clear' | 'reincarnate') => string): void {
    this.stopAmbientFeed();
    const schedule = () => {
      const delay = (45 + Math.random() * 50) * 1000;
      this.ambientTimer = window.setTimeout(() => {
        const type = Math.random() < 0.6 ? 'clear' : 'reincarnate';
        this.push({
          id: `amb-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          type, text: pickText(type), ts: Date.now(), isSelf: false,
        });
        schedule();
      }, delay);
    };
    schedule();
  }

  stopAmbientFeed(): void {
    if (this.ambientTimer !== null) clearTimeout(this.ambientTimer);
    this.ambientTimer = null;
  }

  private later(fn: () => void, ms: number) {
    const t = window.setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
  }

  private pump(): void {
    if (this.showing || this.suppressed || !this.layer) return;
    const msg = this.queue.shift();
    if (!msg) return;
    this.showing = true;
    this.shownTimes.push(Date.now());
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg.text;
    this.layer.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('show')));
    this.later(() => {
      el.classList.remove('show');
      el.classList.add('out');
      this.later(() => {
        el.remove();
        this.showing = false;
        this.pump();
      }, 600);
    }, 300 + 2800);
  }
}
