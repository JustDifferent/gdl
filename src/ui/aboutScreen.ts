import type { MetaState } from '../types/game';
import { ACHIEVEMENT_DEFS } from '../core/achievements';

export interface AboutScreenProps {
  meta: MetaState;
  onToggleSound(enabled: boolean): void;
  onToggleCaptions(enabled: boolean): void;
  onChangeTotalLevels(count: 60 | 80 | 100): void;
  onBack(): void;
}

export function renderAboutScreen(container: HTMLElement, props: AboutScreenProps): () => void {
  const el = document.createElement('div');
  el.className = 'screen about';
  const sec = (title: string) => {
    const s = document.createElement('section');
    const h = document.createElement('h3');
    h.textContent = title;
    s.appendChild(h);
    el.appendChild(s);
    return s;
  };
  const p = (parent: HTMLElement, text: string, cls = '') => {
    const d = document.createElement('div');
    d.textContent = text;
    if (cls) d.className = cls;
    parent.appendChild(d);
    return d;
  };

  const back = document.createElement('button');
  back.className = 'back';
  back.textContent = '返回';
  back.onclick = () => props.onBack();
  el.appendChild(back);

  const how = sec('说明');
  p(how, '你是一团毛球，在黑暗中寻找出口。');
  p(how, '键盘：W A S D 或 方向键移动。触屏：滑动移动。', 'dim');

  const set = sec('设置');
  const toggle = (label: string, init: boolean, fn: (v: boolean) => void) => {
    const row = document.createElement('div');
    row.className = 'opt';
    const l = document.createElement('span');
    l.textContent = label;
    const b = document.createElement('button');
    let v = init;
    const paint = () => { b.textContent = v ? '开' : '关'; b.classList.toggle('on', v); };
    paint();
    b.onclick = () => { v = !v; paint(); fn(v); };
    row.append(l, b);
    set.appendChild(row);
  };
  toggle('音效', props.meta.soundEnabled, props.onToggleSound);
  toggle('开场文字稿', props.meta.captionsEnabled, props.onToggleCaptions);

  const lv = document.createElement('div');
  lv.className = 'opt';
  const ll = document.createElement('span');
  ll.textContent = '下一轮关卡数';
  lv.appendChild(ll);
  const lvBtns: [number, HTMLElement][] = [];
  ([60, 80, 100] as const).forEach((n) => {
    const b = document.createElement('button');
    b.textContent = String(n);
    b.classList.toggle('on', props.meta.totalLevelsConfig === n);
    b.onclick = () => {
      lvBtns.forEach(([k, x]) => x.classList.toggle('on', k === n));
      props.onChangeTotalLevels(n);
    };
    lvBtns.push([n, b]);
    lv.appendChild(b);
  });
  set.appendChild(lv);

  const ach = sec('成就');
  const unlocked = new Set(props.meta.achievements.map((a) => a.id));
  ACHIEVEMENT_DEFS.forEach((d) => {
    const isU = unlocked.has(d.id);
    const row = document.createElement('div');
    row.className = 'ach' + (isU ? ' u' : '');
    const n = document.createElement('span');
    const hiddenLocked = d.category === 'hidden' && !isU;
    n.textContent = hiddenLocked ? '？？？' : d.name;
    const desc = document.createElement('span');
    desc.className = 'small';
    desc.textContent = isU ? d.description : '';
    row.append(n, desc);
    ach.appendChild(row);
  });

  const priv = sec('隐私');
  p(priv, '通关后，你的昵称、总时长、通关日期与各关移动轨迹将上传至排行榜，供他人回看。你可随时在「回看」中将记录设为隐藏。不收集任何其他个人信息。', 'dim small');

  container.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => el.classList.add('visible')));
  return () => {
    el.classList.remove('visible');
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 800);
  };
}
