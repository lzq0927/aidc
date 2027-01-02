// 园区布局（芜湖图纸 / POD）和设施架构（当前一代 / 下一代）是页面加载时定下来的：
// 仿真、3D 场景和可用度模型的规模常量都在启动时按它生成，所以换一个就要重新加载。
// 重新加载本身没法省，但可以不让人看见：先把启动画面淡入盖住，再加载；新页面的第一帧画的还是同一张启动画面
// （index.html 里内联的），场景生成好以后再淡出。前后是一次连续的过渡，中间不会露出没排版的页面。
export type SceneKey = 'aidc.layout' | 'aidc.gen';

const NAME: Record<string, string> = { wuhu: '芜湖图纸布局', pod: 'POD 布局', gen1: '当前一代设施', gen2: '下一代设施' };

export const layoutNow = (): 'wuhu' | 'pod' => { try { return localStorage.getItem('aidc.layout') === 'pod' ? 'pod' : 'wuhu'; } catch { return 'wuhu'; } };
export const genNow = (): 'gen1' | 'gen2' => { try { return localStorage.getItem('aidc.gen') === 'gen2' ? 'gen2' : 'gen1'; } catch { return 'gen1'; } };
export const sceneLabel = () => `${layoutNow() === 'pod' ? 'POD' : '芜湖图纸'} · ${genNow() === 'gen2' ? '下一代' : '当前一代'}`;

let busy = false;
export function switchScene(key: SceneKey, value: string) {
  if (busy) return;
  if ((key === 'aidc.layout' ? layoutNow() : genNow()) === value) return;
  try {
    localStorage.setItem(key, value);
    sessionStorage.setItem('aidc.boot', `正在切换到 ${NAME[value] ?? value}`);
  } catch { return; /* 存不了就不换 */ }
  busy = true;
  const boot = document.getElementById('boot'), text = document.getElementById('boot-text');
  if (text) text.textContent = `正在切换到 ${NAME[value] ?? value}`;
  if (boot) { boot.classList.remove('done'); boot.classList.add('in'); }
  setTimeout(() => location.reload(), boot ? 240 : 0);
}
