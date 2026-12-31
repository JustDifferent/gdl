export interface NamingScreenProps {
  isReincarnation: boolean;
  reincarnationCount: number;
  onConfirm(name: string): void;
  onCancel(): void;
}

export function renderNamingScreen(container: HTMLElement, props: NamingScreenProps): () => void {
  const el = document.createElement('div');
  el.className = 'screen menu-screen';
  const h = document.createElement('div');
  h.className = 'heading';
  h.textContent = props.isReincarnation ? '再次为自己命名' : '你的名字';
  const input = document.createElement('input');
  input.className = 'naming-input';
  input.maxLength = 16;
  input.autocomplete = 'off';
  input.spellcheck = false;
  const actions = document.createElement('div');
  actions.className = 'row-actions';
  const ok = document.createElement('button');
  ok.className = 'menu-btn';
  ok.textContent = '确认';
  const back = document.createElement('button');
  back.className = 'menu-btn dim';
  back.textContent = '返回';
  actions.append(back, ok);
  el.append(h, input, actions);

  let done = false;
  const confirm = () => {
    if (done) return;
    const name = input.value.trim().slice(0, 16);
    if (!name) { input.focus(); return; }
    done = true;
    props.onConfirm(name);
  };
  const cancel = () => { if (!done) { done = true; props.onCancel(); } };
  ok.onclick = confirm;
  back.onclick = cancel;
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Enter') confirm();
    else if (e.key === 'Escape') cancel();
  });

  container.appendChild(el);
  requestAnimationFrame(() => requestAnimationFrame(() => { el.classList.add('visible'); input.focus(); }));
  return () => {
    el.classList.remove('visible');
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 800);
  };
}
