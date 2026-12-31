/**
 * 暗夜迷宫 — 程序化治愈暗夜音景 (纯 Web Audio API，零外部音频文件)
 *
 * 所有声音由振荡器 / 滤波噪声实时合成，经低通 + 轻混响 + 压缩器输出，
 * 保证柔和、无刺耳高频、无 404。
 */

type OscType = 'sine' | 'triangle' | 'sawtooth' | 'square';

interface ToneOpts {
  attack?: number;
  /** 释放时长（秒），默认占满剩余 dur */
  release?: number;
  freqEnd?: number;
  detune?: number;
  /** 低通截止频率 */
  lowpass?: number;
  /** 进入混响的比例 0..1 */
  reverb?: number;
  /** 0..1 干声比例 */
  dry?: number;
  /** 慢速颤音深度 (Hz) */
  vibrato?: number;
  vibratoRate?: number;
}

interface NoiseOpts {
  attack?: number;
  type?: BiquadFilterType;
  f0: number;
  f1?: number;
  q?: number;
  reverb?: number;
  dry?: number;
}

const PENTATONIC = [0, 2, 4, 7, 9];

function pentaFreq(root: number, degree: number): number {
  const oct = Math.floor(degree / PENTATONIC.length);
  const idx = ((degree % PENTATONIC.length) + PENTATONIC.length) % PENTATONIC.length;
  return root * Math.pow(2, (PENTATONIC[idx] + oct * 12) / 12);
}

function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SoundEngine {
  private enabled = true;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dryBus: GainNode | null = null;
  private reverbBus: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private lastStepAt = 0;
  private lastBumpAt = 0;
  private readonly masterLevel = 0.55;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.ctx && this.master) {
      const now = this.ctx.currentTime;
      this.master.gain.cancelScheduledValues(now);
      this.master.gain.setTargetAtTime(enabled ? this.masterLevel : 0, now, enabled ? 0.05 : 0.04);
    }
    if (enabled) this.unlock();
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  /** 在用户手势中调用以解除浏览器自动播放限制 */
  unlock(): void {
    try {
      const ctx = this.ensure();
      if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    } catch {
      /* 静默 */
    }
  }

  // ───────────────────────── 游戏音效 ─────────────────────────

  playStep(stageIndex: number): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - this.lastStepAt < 0.04) return;
    this.lastStepAt = t;
    const s = this.clampStage(stageIndex);
    const jitter = 0.9 + Math.random() * 0.2;
    // 毛絮：极短低通噪声 + 轻柔低频“噗”
    this.noise(t, 0.11, 0.05, { attack: 0.012, type: 'lowpass', f0: (650 - s * 30) * jitter, f1: 260, q: 0.4, dry: 0.9, reverb: 0.12 });
    this.tone('sine', 150 * jitter, t, 0.09, 0.035, { attack: 0.006, freqEnd: 88, dry: 0.9, reverb: 0.05 });
  }

  playWallBump(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    if (t - this.lastBumpAt < 0.12) return;
    this.lastBumpAt = t;
    this.tone('sine', 96, t, 0.16, 0.07, { attack: 0.004, freqEnd: 52, dry: 1, reverb: 0.04 });
    this.noise(t, 0.07, 0.025, { attack: 0.004, type: 'lowpass', f0: 320, q: 0.3, dry: 1, reverb: 0 });
  }

  playLevelClear(stageIndex: number): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime + 0.02;
    const s = this.clampStage(stageIndex);

    // 空灵踏阶：两三级轻柔上行的低音
    const stairs = 3;
    for (let i = 0; i < stairs; i++) {
      const f = pentaFreq(196, i * 2 + 1);
      this.tone('sine', f, t + i * 0.16, 0.5, 0.05, { attack: 0.02, reverb: 0.5, lowpass: 900 });
      this.noise(t + i * 0.16, 0.08, 0.018, { attack: 0.01, type: 'lowpass', f0: 420, q: 0.3, reverb: 0.2 });
    }

    // 清脆悠长星鸣：随层级逐步更恢弘
    const start = t + stairs * 0.16 + 0.1;
    const noteCount = 2 + s; // 2..9
    const spacing = 0.12 - s * 0.006;
    const root = 523.25; // C5
    const tail = 2.0 + s * 0.45;
    for (let i = 0; i < noteCount; i++) {
      const f = pentaFreq(root, i + (s >= 4 ? -2 : 0));
      const amp = 0.05 * (0.8 + 0.2 * (i / Math.max(1, noteCount - 1)));
      this.bell(f, start + i * spacing, tail - i * 0.1, amp);
    }
    // 收束的高音星鸣
    const top = pentaFreq(root, noteCount + 1);
    this.bell(top, start + noteCount * spacing + 0.05, tail + 0.8, 0.06);

    // 更高层级：叠加柔和低音垫与八度
    if (s >= 2) {
      const padDur = 2.2 + s * 0.4;
      this.tone('sine', 130.81, start - 0.1, padDur, 0.035 + s * 0.004, { attack: 0.5, release: padDur * 0.6, reverb: 0.6, lowpass: 700 });
      this.tone('sine', 196.0, start - 0.1, padDur, 0.025 + s * 0.003, { attack: 0.6, release: padDur * 0.6, reverb: 0.6, lowpass: 800 });
    }
    if (s >= 5) {
      const padDur = 4 + (s - 5) * 0.6;
      this.tone('triangle', 261.63, start, padDur, 0.02, { attack: 0.8, release: padDur * 0.6, reverb: 0.8, lowpass: 1200, detune: 6 });
      this.tone('sine', 783.99, start + 0.3, padDur, 0.016, { attack: 0.9, release: padDur * 0.6, reverb: 0.9, vibrato: 2, vibratoRate: 0.3 });
    }
  }

  playRiftTrigger(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone('sawtooth', 68, t, 0.9, 0.06, { attack: 0.08, freqEnd: 44, lowpass: 180, dry: 1, reverb: 0.2 });
    this.tone('sawtooth', 72, t, 0.9, 0.05, { attack: 0.1, freqEnd: 46, lowpass: 170, detune: 8, dry: 1, reverb: 0.2 });
    this.tone('sine', 41, t, 1.0, 0.07, { attack: 0.1, dry: 1 });
  }

  playMistTrigger(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.noise(t, 1.5, 0.045, { attack: 0.45, type: 'bandpass', f0: 380, f1: 820, q: 0.6, reverb: 0.5, dry: 0.7 });
    this.noise(t + 0.4, 1.3, 0.025, { attack: 0.4, type: 'bandpass', f0: 900, f1: 320, q: 0.5, reverb: 0.6, dry: 0.5 });
  }

  playBacktrackWhisper(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    this.tone('sine', 116, t, 2.0, 0.07, { attack: 0.4, freqEnd: 62, vibrato: 3, vibratoRate: 0.8, reverb: 0.5, lowpass: 400 });
    this.noise(t, 1.8, 0.035, { attack: 0.5, type: 'lowpass', f0: 500, f1: 150, q: 0.4, reverb: 0.5 });
  }

  playOpeningTone(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    const dur = 12;
    // 低沉恒定的“树之呼吸”和弦
    this.tone('sine', 55, t, dur, 0.07, { attack: 2.8, release: 3.5, reverb: 0.3 });
    this.tone('sine', 82.41, t + 0.3, dur - 0.3, 0.05, { attack: 3, release: 3.5, reverb: 0.5, lowpass: 600 });
    this.tone('triangle', 110, t + 0.6, dur - 0.6, 0.03, { attack: 3, release: 3.5, reverb: 0.6, lowpass: 500, detune: 5 });
    // 远处的稀疏星点
    this.bell(880, t + 1.2, 3.2, 0.018);
    this.bell(659.25, t + 5.2, 3.5, 0.015);
    this.bell(987.77, t + 9.0, 3.5, 0.014);
  }

  playIntervalTone(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    const dur = 6;
    this.tone('sine', 73.42, t, dur, 0.06, { attack: 1.2, release: 2.5, reverb: 0.5, lowpass: 500 });
    this.tone('triangle', 110, t + 0.2, dur - 0.2, 0.025, { attack: 1.4, release: 2.5, reverb: 0.6, lowpass: 500, detune: 4 });
    this.bell(739.99, t + 0.6, 3.0, 0.02);
  }

  playEndingStarlight(): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t = ctx.currentTime;
    // 缓缓升腾的星鸣瀑布
    const count = 10;
    for (let i = 0; i < count; i++) {
      this.bell(pentaFreq(392, i), t + i * 0.18, 3.5 + i * 0.25, 0.03 + i * 0.002);
    }
    // 柔和铺展的光之和弦
    const dur = 6.5;
    this.tone('sine', 261.63, t + 0.4, dur, 0.05, { attack: 1.2, release: 3.5, reverb: 0.8, lowpass: 1600 });
    this.tone('sine', 392.0, t + 0.6, dur, 0.04, { attack: 1.4, release: 3.5, reverb: 0.8, lowpass: 1800 });
    this.tone('sine', 523.25, t + 0.8, dur, 0.035, { attack: 1.4, release: 3.5, reverb: 0.9, lowpass: 2200, vibrato: 1.5, vibratoRate: 0.25 });
    this.tone('sine', 130.81, t + 0.3, dur + 1, 0.06, { attack: 1.4, release: 4, reverb: 0.6, lowpass: 500 });
    // 最后一枚悠长的星
    this.bell(1046.5, t + count * 0.18 + 0.1, 6.0, 0.05);
  }

  /**
   * 画外音：不使用系统语音合成，改以低频呼吸般的氛围共鸣表达“有人在低语”。
   * 按字数产生类音节的起伏，音高/形态由文本哈希决定，保证同一句稳定一致。
   */
  playVoiceWhisper(text: string): void {
    const ctx = this.ensure();
    if (!ctx) return;
    const t0 = ctx.currentTime + 0.05;
    const chars = Array.from(text.replace(/[\s，。！？、,.!?「」]/g, ''));
    const n = Math.max(2, Math.min(chars.length, 18));
    const rnd = mulberry(hashString(text));
    const base = 92 + rnd() * 26; // 低沉男低音区域
    const syl = 0.26;
    const total = n * syl + 0.6;

    // 持续的低频共鸣床
    this.tone('sine', base, t0, total, 0.05, { attack: 0.35, release: 0.7, reverb: 0.55, lowpass: 380, vibrato: 1.2, vibratoRate: 0.6 });
    this.tone('triangle', base * 2, t0 + 0.05, total, 0.018, { attack: 0.4, release: 0.7, reverb: 0.6, lowpass: 520, detune: 7 });

    for (let i = 0; i < n; i++) {
      const ts = t0 + 0.15 + i * syl;
      const amp = 0.4 + rnd() * 0.6;
      const f1 = 260 + rnd() * 240; // 元音共振峰（低、柔）
      const f2 = 520 + rnd() * 380;
      this.noise(ts, syl * 0.95, 0.035 * amp, { attack: syl * 0.35, type: 'bandpass', f0: f1, f1: f2, q: 1.8, reverb: 0.5, dry: 0.8 });
      this.tone('sine', base * (1 + (rnd() - 0.5) * 0.18), ts, syl * 1.1, 0.03 * amp, { attack: syl * 0.3, release: syl * 0.7, reverb: 0.5, lowpass: 480 });
    }
  }

  // ───────────────────────── 内部合成 ─────────────────────────

  private clampStage(s: number): number {
    if (!Number.isFinite(s)) return 0;
    return Math.max(0, Math.min(7, Math.floor(s)));
  }

  private ensure(): AudioContext | null {
    if (!this.enabled) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const Ctor: typeof AudioContext | undefined =
        window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      try {
        this.build(new Ctor());
      } catch {
        this.ctx = null;
        return null;
      }
    }
    const ctx = this.ctx;
    if (ctx && ctx.state === 'suspended') void ctx.resume().catch(() => undefined);
    return ctx;
  }

  private build(ctx: AudioContext): void {
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = this.enabled ? this.masterLevel : 0;

    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.knee.value = 24;
    comp.ratio.value = 4;
    comp.attack.value = 0.01;
    comp.release.value = 0.3;

    // 总线低通：永远削去刺耳高频
    const soft = ctx.createBiquadFilter();
    soft.type = 'lowpass';
    soft.frequency.value = 5200;
    soft.Q.value = 0.4;

    master.connect(soft);
    soft.connect(comp);
    comp.connect(ctx.destination);

    const dry = ctx.createGain();
    dry.gain.value = 1;
    dry.connect(master);

    const reverb = ctx.createConvolver();
    reverb.buffer = this.makeImpulse(ctx, 2.8, 2.6);
    const rGain = ctx.createGain();
    rGain.gain.value = 0.7;
    reverb.connect(rGain);
    rGain.connect(master);
    const send = ctx.createGain();
    send.gain.value = 1;
    send.connect(reverb);

    this.master = master;
    this.dryBus = dry;
    this.reverbBus = send;

    // 共享白噪声缓冲
    const len = ctx.sampleRate * 2;
    const nb = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = nb.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // 略偏粉红，更柔
      const w = Math.random() * 2 - 1;
      last = last * 0.55 + w * 0.45;
      d[i] = last * 1.6;
    }
    this.noiseBuf = nb;
  }

  private makeImpulse(ctx: AudioContext, seconds: number, decay: number): AudioBuffer {
    const rate = ctx.sampleRate;
    const len = Math.floor(rate * seconds);
    const buf = ctx.createBuffer(2, len, rate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const env = Math.pow(1 - i / len, decay);
        const w = Math.random() * 2 - 1;
        lp = lp * 0.6 + w * 0.4; // 去高频
        d[i] = lp * env;
      }
    }
    return buf;
  }

  private route(node: AudioNode, dry: number, reverb: number): void {
    if (!this.ctx || !this.dryBus || !this.reverbBus) return;
    if (dry > 0) {
      if (dry >= 1) {
        node.connect(this.dryBus);
      } else {
        const g = this.ctx.createGain();
        g.gain.value = dry;
        node.connect(g);
        g.connect(this.dryBus);
      }
    }
    if (reverb > 0) {
      const g = this.ctx.createGain();
      g.gain.value = reverb;
      node.connect(g);
      g.connect(this.reverbBus);
    }
  }

  private tone(type: OscType, freq: number, t: number, dur: number, peak: number, o: ToneOpts = {}): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const attack = Math.min(o.attack ?? 0.01, dur * 0.8);
    const release = Math.min(o.release ?? Math.max(0.02, dur - attack), dur);
    const end = t + dur;

    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    if (o.freqEnd && o.freqEnd > 0) osc.frequency.exponentialRampToValueAtTime(o.freqEnd, end);
    if (o.detune) osc.detune.value = o.detune;

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    env.gain.setValueAtTime(Math.max(0.0002, peak), Math.max(t + attack, end - release));
    env.gain.exponentialRampToValueAtTime(0.0001, end);

    osc.connect(env);
    let out: AudioNode = env;
    if (o.lowpass) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.lowpass;
      f.Q.value = 0.5;
      out.connect(f);
      out = f;
    }

    if (o.vibrato) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = o.vibratoRate ?? 4;
      const lg = ctx.createGain();
      lg.gain.value = o.vibrato;
      lfo.connect(lg);
      lg.connect(osc.frequency);
      lfo.start(t);
      lfo.stop(end + 0.05);
    }

    this.route(out, o.dry ?? 1, o.reverb ?? 0);
    osc.start(t);
    osc.stop(end + 0.05);
  }

  private noise(t: number, dur: number, peak: number, o: NoiseOpts): void {
    const ctx = this.ctx;
    if (!ctx || !this.noiseBuf) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const offset = Math.random() * 1.5;

    const f = ctx.createBiquadFilter();
    f.type = o.type ?? 'lowpass';
    f.Q.value = o.q ?? 0.7;
    f.frequency.setValueAtTime(o.f0, t);
    if (o.f1 && o.f1 > 0) f.frequency.exponentialRampToValueAtTime(o.f1, t + dur);

    const attack = Math.min(o.attack ?? 0.02, dur * 0.8);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

    src.connect(f);
    f.connect(env);
    this.route(env, o.dry ?? 1, o.reverb ?? 0);
    src.start(t, offset);
    src.stop(t + dur + 0.05);
  }

  /** 柔和的钟/星鸣：基频 + 少量非谐泛音，指数衰减，高频被总线低通柔化 */
  private bell(freq: number, t: number, dur: number, amp: number): void {
    const partials: Array<[number, number, number]> = [
      [1, 1, 1],
      [2.0, 0.35, 0.6],
      [2.76, 0.18, 0.38],
      [4.07, 0.08, 0.22],
    ];
    for (const [ratio, gain, decayScale] of partials) {
      const f = freq * ratio;
      if (f > 6000) continue;
      this.tone('sine', f, t, Math.max(0.3, dur * decayScale), amp * gain, {
        attack: 0.006,
        release: Math.max(0.28, dur * decayScale - 0.006),
        reverb: 0.75,
        dry: 0.7,
      });
    }
  }
}
