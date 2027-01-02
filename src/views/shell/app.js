import './style.css';
import './chrome.css';
import { toast } from '../shared/toast.ts';
import { mountPortal } from '../portal/Portal.tsx';
import { mountStages } from '../stage/Stage.tsx';
import { parse as parseRoute, go as goRoute } from '../../platform/route.ts';
import { init as initDesign } from '../../platform/design.ts';
import { openCount, subscribe as onFeedback } from '../../platform/feedback.ts';
import { initEmbeds } from '../../platform/bridge.ts';
import { STAGES } from '../../platform/stages.ts';
import { genNow, layoutNow, sceneLabel, switchScene } from './scene-switch.ts';
import { CAMPUS } from '../../model/campus.ts';

const $ = (s) => document.querySelector(s);
const GEN = genNow(), ZONE_WORD = CAMPUS.zoneWord;
// ---------- 全站路由和常驻导航栏 ----------
// 地址：#/ 总览（3D 在后面当背景）· #/twin 3D 孪生 · #/analyze/… 可靠性分析 · #/design、#/verify、#/field 另外三环。
// 导航栏（index.html 的 #appbar）始终在同一个位置，换页只换它下面的内容；body[data-view] 决定哪一层可见。
$('#ab-origin').onclick = () => import('../shared/Provenance.tsx').then(m => m.showSources());
initDesign(GEN); initEmbeds();
const stages = mountStages($('#stages'), GEN);
const portal = mountPortal($('#portal'), {
  onTwin: () => goRoute({ view: 'twin', rest: [] }),
  onStage: (s, rest = []) => goRoute({ view: 'stage', stage: s, rest }),
});
window.portal = portal;
let curView = '';
const navBtns = [...$('#ab-nav').querySelectorAll('button')], navInd = $('#ab-ind');
function syncNav() {
  let on = null;
  for (const b of navBtns) { const hit = b.dataset.to === curView; b.classList.toggle('on', hit); if (hit) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); if (hit) on = b; }
  navInd.style.opacity = on ? 1 : 0;
  if (on) { on.scrollIntoView({block:'nearest',inline:'nearest'}); navInd.style.width = `${on.offsetWidth - 24}px`; navInd.style.transform = `translateX(${on.offsetLeft + 12}px)`; }
}
function syncBadges() { for (const b of navBtns) { const em = b.querySelector('em'); if (em) { const n = openCount(b.dataset.to); em.textContent = n ? String(n) : ''; em.title = n ? `${n} 条回馈待处理` : ''; } } syncNav(); }

let workspace, navigation = 0;
async function applyRoute() {
  const ticket = ++navigation;
  const r = parseRoute(), v = r.view === 'stage' ? r.stage : r.view;
  const loading = $('#route-loading');
  closeScene();
  loading.hidden = true;
  if (v === 'analyze' || v === 'twin') {
    if (!workspace || (v === 'twin' && !window.twin)) {
      loading.textContent = v === 'twin' ? '正在加载 3D 园区…' : '正在准备分析模型…';
      loading.hidden = false;
      await new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      if (ticket !== navigation) return;
      try {
        workspace = await import('./workspace.js');
      } catch (error) {
        console.error(error);
        if (ticket === navigation) {
          loading.hidden = true;
          toast('分析模块加载失败，请检查网络并刷新页面。');
          goRoute({view:'portal'});
        }
        return;
      }
      if (ticket !== navigation) return;
    }
  }
  loading.hidden = true;
  if (workspace && !workspace.showWorkspace(v,r.rest)) return;
  if (v === 'portal') { stages.close(); portal.open(); }
  else {
    portal.close();
    if (r.view === 'stage' && v !== 'analyze') stages.open(v, r.rest);
    else stages.close();
  }
  curView = v;
  document.body.dataset.view = v;
  document.title = `${v === 'portal' ? '' : v === 'twin' ? '3D 孪生 · ' : STAGES.find(x => x.id === v).name + ' · '}ReMAP-AIDC`;
  syncNav();
}
for (const b of navBtns) {
  const to = b.dataset.to, st = STAGES.find((x) => x.id === to);
  b.title = st ? `${st.no} ${st.name}：${st.brief}` : to === 'portal' ? '总览：四个环节和它们之间的联动' : '3D 数字孪生：逐级进入园区、机房楼、超节点、机柜，注入故障看过程';
  b.onclick = () => goRoute(to === 'portal' ? { view: 'portal' } : to === 'twin' ? { view: 'twin', rest: [] } : { view: 'stage', stage: to, rest: [] });
}
$('#ab-brand').onclick = () => goRoute({ view: 'portal' });
onFeedback(syncBadges);
addEventListener('aidc:feedback-unsaved', () => toast('浏览器存储不可用，回馈仅保留到本次刷新前。', undefined, 9000));
addEventListener('resize', syncNav);

// 场景口径：园区布局（芜湖图纸 / POD）和设施架构（当前一代 / 下一代）。全站共用，都是页面加载时定的，
// 换一个要重新加载——过渡由 scene-switch.ts 盖住（启动画面淡入 → 加载 → 淡出），中间不会露出没排版的页面。
const sceneBtn = $('#ab-scene'), sceneMenu = $('#scene-menu');
function closeScene() { sceneMenu.classList.add('hidden'); sceneBtn.classList.remove('on'); }
sceneBtn.firstElementChild.textContent = sceneLabel();
sceneBtn.onclick = (e) => { e.stopPropagation(); const open = sceneMenu.classList.toggle('hidden'); sceneBtn.classList.toggle('on', !open); };
{
  const pick = (sel, cur, key) => { for (const b of $(sel).children) { b.classList.toggle('on', b.dataset.v === cur); b.onclick = () => { if (b.dataset.v !== cur) { closeScene(); switchScene(key, b.dataset.v); } }; } };
  pick('#seg-layout', layoutNow(), 'aidc.layout'); pick('#seg-gen', GEN, 'aidc.gen');
  const h = $('#lv-hint'); if (h) h.textContent = `点击逐级进入：园区 → 机房楼 → ${ZONE_WORD} → 超节点 → 机柜 / 设备内部；Esc 返回上一级。`;
  const pt = $('#podgrid-title'); if (pt) pt.textContent = `${ZONE_WORD} 状态 `;
}
addEventListener('pointerdown', (e) => { if (!e.target.closest('#scene-menu') && !e.target.closest('#ab-scene')) closeScene(); });


addEventListener('hashchange', applyRoute);
addEventListener('keydown', e => {
  if (e.key === 'Escape' && !sceneMenu.classList.contains('hidden')) {
    closeScene();
    e.stopImmediatePropagation();
  }
});
document.documentElement.classList.add('ready');
applyRoute().finally(() => {
  $('#boot').classList.add('done');
  syncBadges();
});
document.fonts?.ready?.then(syncNav);
