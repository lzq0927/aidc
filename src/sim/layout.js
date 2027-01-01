// 园区布局的选择和分区的叫法。单独放一个文件，仿真内核和业务模型都要用。
export const LAYOUT = (() => {
  let v = globalThis.__AIDC_LAYOUT__;
  if (!v) try { v = globalThis.localStorage?.getItem('aidc.layout'); } catch { /* 没有本地存储 */ }
  // 过渡期：3D 和 2D 系统图还没有画图纸布局，不指定时先用 pod；画好以后把默认值换成 wuhu
  return v === 'wuhu' ? 'wuhu' : 'pod';
})();
const WUHU = LAYOUT === 'wuhu';
/** 冷源分区的叫法：象限 n / POD-n。 */
export const ZONE_WORD = WUHU ? '象限' : 'POD';
export const zoneName = (p) => (WUHU ? `象限 ${p}` : `POD-${p}`);
