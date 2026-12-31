import type { RunRecord } from '../types/game';
import { GAME_CONSTANTS } from '../types/game';

export interface MainMenuProps {
  run: RunRecord | null;
  reincarnationCount: number;
  onStartNew(): void;
  onContinue(): void;
  onReincarnate(): void;
  onReview(): void;
  onLeaderboard(): void;
  onAbout(): void;
}

export function renderMainMenu(container: HTMLElement, props: MainMenuProps): () => void {
  const el = document.createElement('div');
  el.className = 'screen menu-screen';
  const title = document.createElement('h1');
  title.className = 'title';
  title.textContent = '暗夜迷宫';
  const menu = document.createElement('div');
  menu.className = 'menu';
  el.append(title, menu);

  const add = (label: string, fn: () => void, hint?: string) => {
    const b = document.createElement('button');
    b.className = 'menu-btn';
    b.textContent = label;
    if (hint) {
      const s = document.createElement('small');
      s.textContent = hint;
      b.appendChild(s);
    }
    b.onclick = fn;
    menu.appendChild(b);
  };

  const run = props.run;
  if (run && run.isCleared) {
    if (props.reincarnationCount < GAME_CONSTANTS.MAX_REINCARNATIONS) add('轮回', props.onReincarnate);
    add('回看', props.onReview);
  } else if (run) {
    add('继续游戏', props.onContinue, `${run.currentLevelIndex} / ${run.totalLevels}`);
  } else {
    add('开始游戏', props.onStartNew);
  }
  add('排行榜', props.onLeaderboard);
  add('关于', props.onAbout);

  container.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('visible')));
  return () => {
    el.classList.remove('visible');
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 800);
  };
}
