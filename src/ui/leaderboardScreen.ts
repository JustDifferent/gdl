import type { LeaderboardEntry } from '../types/game';

export interface LeaderboardScreenProps {
  entries: LeaderboardEntry[];
  onSelectEntry(entry: LeaderboardEntry): void;
  onBack(): void;
}

export function formatDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return h > 0 ? `${h}h ${m}m ${sec}s` : `${m}m ${sec}s`;
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function renderLeaderboardScreen(container: HTMLElement, props: LeaderboardScreenProps): () => void {
  const el = document.createElement('div');
  el.className = 'screen';
  const back = document.createElement('button');
  back.className = 'back';
  back.textContent = '返回';
  back.onclick = () => props.onBack();
  const h = document.createElement('div');
  h.className = 'heading';
  h.textContent = '排行榜';
  el.append(back, h);

  const sorted = props.entries.filter((e) => e.isPublic).slice().sort((a, b) => a.totalMs - b.totalMs);
  if (sorted.length === 0) {
    const e = document.createElement('div');
    e.className = 'empty';
    e.textContent = '尚无记录';
    el.appendChild(e);
  } else {
    const list = document.createElement('div');
    list.className = 'list';
    const head = document.createElement('div');
    head.className = 'lb-row head';
    ['#', '昵称', '总时长', '重生', '日期'].forEach((t, i) => {
      const c = document.createElement('span');
      c.textContent = t;
      if (i === 4) c.className = 'date';
      head.appendChild(c);
    });
    list.appendChild(head);
    sorted.forEach((entry, i) => {
      const row = document.createElement('div');
      row.className = 'lb-row' + (entry.isLocalPlayer ? ' me' : '');
      const cells = [String(i + 1), entry.name, formatDuration(entry.totalMs), String(entry.reincarnationCount), formatDate(entry.clearedAt)];
      cells.forEach((t, k) => {
        const c = document.createElement('span');
        c.textContent = t;
        if (k === 0 || k === 2 || k === 3) c.className = 'num';
        if (k === 4) c.className = 'date';
        row.appendChild(c);
      });
      row.onclick = () => props.onSelectEntry(entry);
      list.appendChild(row);
    });
    el.appendChild(list);
  }

  container.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('visible')));
  return () => {
    el.classList.remove('visible');
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 800);
  };
}
