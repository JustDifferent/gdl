import type { LeaderboardEntry, Difficulty } from '../types/game';
import { ReplayCanvas } from './replayCanvas';
import { formatDuration, formatDate } from './leaderboardScreen';

export interface ArchiveReplayScreenProps {
  entry: LeaderboardEntry;
  isOwnRecord: boolean;
  ownRuns?: LeaderboardEntry[];
  onSelectOwnRun?(runId: string): void;
  onToggleVisibility?(runId: string, isPublic: boolean): void;
  onBack(): void;
}

const BAR: Record<Difficulty, { h: number; c: string }> = {
  easy: { h: 34, c: '#3a3a3c' },
  normal: { h: 54, c: '#8A8A8A' },
  hard: { h: 72, c: '#F2F6FF' },
};

export function renderArchiveReplayScreen(container: HTMLElement, props: ArchiveReplayScreenProps): () => void {
  const { entry } = props;
  const el = document.createElement('div');
  el.className = 'screen archive';
  const mk = <K extends keyof HTMLElementTagNameMap>(t: K, cls = '', text = '') => {
    const e = document.createElement(t);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };

  const back = mk('button', 'back', '返回');
  back.onclick = () => props.onBack();
  el.appendChild(back);
  el.appendChild(mk('div', 'heading', entry.name));

  const meta = mk('div', 'meta-line');
  const addMeta = (k: string, v: string) => {
    const s = mk('span', '', k + ' ');
    s.appendChild(mk('b', '', v));
    meta.appendChild(s);
  };
  addMeta('总时长', formatDuration(entry.totalMs));
  addMeta('重生', String(entry.reincarnationCount));
  addMeta('通关', formatDate(entry.clearedAt));
  if (props.isOwnRecord) {
    const sw = mk('button', 'switch');
    let pub = entry.isPublic;
    const paint = () => { sw.textContent = pub ? '公开' : '隐藏'; sw.classList.toggle('on', pub); };
    paint();
    sw.onclick = () => { pub = !pub; paint(); props.onToggleVisibility?.(entry.runId, pub); };
    meta.appendChild(sw);
  }
  el.appendChild(meta);

  if (props.isOwnRecord && props.ownRuns && props.ownRuns.length > 1) {
    const runs = mk('div', 'controls');
    props.ownRuns.forEach((r, i) => {
      const b = mk('button', r.runId === entry.runId ? 'on' : '', `第 ${i + 1} 轮`);
      b.onclick = () => props.onSelectOwnRun?.(r.runId);
      runs.appendChild(b);
    });
    el.appendChild(runs);
  }

  // difficulty bars
  const bars = mk('div', 'bars');
  const barEls: HTMLElement[] = [];
  const total = entry.levels.length || entry.difficulties.length;
  for (let i = 0; i < total; i++) {
    const d = entry.levels[i]?.difficulty ?? entry.difficulties[i] ?? 'normal';
    const b = mk('div', 'bar');
    b.style.height = BAR[d].h + 'px';
    b.style.background = BAR[d].c;
    b.title = `${i + 1}`;
    b.onclick = () => loadIdx(i);
    bars.appendChild(b);
    barEls.push(b);
  }
  el.appendChild(bars);

  const info = mk('div', 'meta-line small');
  el.appendChild(info);
  const wrap = mk('div', 'replay-wrap');
  el.appendChild(wrap);
  const scrub = mk('input', 'scrub');
  scrub.type = 'range';
  scrub.min = '0'; scrub.max = '0'; scrub.value = '0';
  el.appendChild(scrub);

  const controls = mk('div', 'controls');
  const prev = mk('button', '', '上一关');
  const playBtn = mk('button', '', '播放');
  const next = mk('button', '', '下一关');
  controls.append(prev, playBtn, next);
  const speedBtns = new Map<number, HTMLElement>();
  ([0.5, 1, 3, 10] as const).forEach((s) => {
    const b = mk('button', s === 1 ? 'on' : '', `${s}×`);
    b.onclick = () => { rc.setSpeed(s); speedBtns.forEach((x, k) => x.classList.toggle('on', k === s)); };
    speedBtns.set(s, b);
    controls.appendChild(b);
  });
  el.appendChild(controls);

  const rc = new ReplayCanvas();
  let cur = -1;
  const diffName: Record<Difficulty, string> = { easy: '简单', normal: '普通', hard: '苦难' };

  function loadIdx(i: number) {
    const lv = entry.levels[i];
    if (!lv) return;
    cur = i;
    barEls.forEach((b, k) => b.classList.toggle('sel', k === i));
    info.textContent = `第 ${lv.index} 关 · ${diffName[lv.difficulty]} · 打开 ${lv.enterCount} 次 · 耗时 ${formatDuration(lv.elapsedMs)}`;
    rc.loadLevel(lv);
  }
  rc.onStepChange = (s, t) => { scrub.max = String(t); scrub.value = String(s); };
  rc.onPlayStateChange = (p) => { playBtn.textContent = p ? '暂停' : '播放'; };
  playBtn.onclick = () => (rc.isPlaying() ? rc.pause() : rc.play());
  prev.onclick = () => loadIdx(Math.max(0, cur - 1));
  next.onclick = () => loadIdx(Math.min(entry.levels.length - 1, cur + 1));
  scrub.oninput = () => rc.seekToStep(Number(scrub.value));

  container.appendChild(el);
  rc.mount(wrap);
  if (entry.levels.length) loadIdx(0);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('visible')));

  return () => {
    rc.destroy();
    el.classList.remove('visible');
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 800);
  };
}
