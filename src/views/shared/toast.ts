// 轻提示：代替浏览器的 alert。几秒后自己消失，可以带一个动作（例如"去看看"）。
export function toast(text: string, action?: { label: string; run: () => void }, ms = 4200) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action.label;
    b.onclick = () => { action.run(); close(); };
    el.appendChild(b);
  }
  const close = () => { el.classList.add('out'); setTimeout(() => el.remove(), 320); };
  host.appendChild(el);
  while (host.children.length > 3) host.firstElementChild?.remove();
  setTimeout(close, ms);
}
