export interface HudProps {
  levelIndex: number;
  totalLevels: number;
  enterCount: number;
  onExitToMenu(): void;
}

export function renderGameHUD(
  container: HTMLElement,
  props: HudProps,
): { update(levelIndex: number, totalLevels: number, enterCount: number): void; destroy(): void } {
  const el = document.createElement('div');
  el.className = 'hud';
  const progress = document.createElement('div');
  progress.className = 'hud-progress';
  const enter = document.createElement('div');
  enter.className = 'hud-enter';
  enter.dataset.tip = '本关进入次数';
  const exit = document.createElement('button');
  exit.className = 'hud-exit';
  exit.textContent = '返回';
  exit.onclick = () => props.onExitToMenu();
  el.append(enter, progress, exit);
  container.appendChild(el);

  const update = (l: number, t: number, e: number) => {
    progress.textContent = `${l} / ${t}`;
    enter.textContent = String(e);
  };
  update(props.levelIndex, props.totalLevels, props.enterCount);

  return { update, destroy: () => el.remove() };
}
