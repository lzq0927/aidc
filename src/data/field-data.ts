// 设施设备的故障率、修复时间、按需动作失败概率：一张表，故障库、可靠性模型、页面都从这里读。
//
// 取值的来历分五级（页面上用同样的字样标注）：
//   original  公开文献，原文里亲眼看到的数（表号、页码见 src/data/field/public-sources.json）
//   secondary 公开文献，但只看到别人的转引
//   derived   由上面的数换算出来的（换算方法写在 note 里）
//   assumed   没有查到公开数据，本项目的假设
//   user      用户提供的现网数据（data/field-data.override.json，存在时按 id 覆盖）
//
// 适用性：公开数据主要是美军 PREP 数据库（1990s–2000s 美国商业 / 工业 / 军事设施）和美国核电站的统计，
// 都不是数据中心专有的，更不是芜湖现场的数。拿到现网数据后用覆盖文件替换。
/// <reference types="vite/client" />
import PUBLIC from './field/public-sources.json';
import INCIDENTS_RAW from './field/incidents.json';
import OUTAGE_RAW from './field/outage-stats.json';

export type Level = 'original' | 'secondary' | 'derived' | 'assumed' | 'user' | 'drawing';
export const LEVEL_NAME: Record<Level, string> = { original: '公开文献（原文）', secondary: '公开文献（转引）', derived: '由公开数据换算', assumed: '假设', user: '现网数据', drawing: '华为公开图纸' };

/** 一条公开来源（public-sources.json 的一行）。 */
export interface PublicSource { id: string; device: string; failureRatePerYear: number | null; rateBasis: 'calendar' | 'operating' | null; mttrHours: number | null; failOnDemand: number | null; sample: string | null; source: string; url: string; verified: 'original' | 'secondary'; note: string }
export const SOURCES = PUBLIC as PublicSource[];
export const SOURCE: Record<string, PublicSource> = Object.fromEntries(SOURCES.map((s) => [s.id, s]));

/** 一种设备在本项目里采用的取值。refs 指向 public-sources.json 的 id；没有 refs 的就是假设。 */
export interface FieldRow {
  id: string; name: string;
  /** 运行期故障率，次 / 年 / 台（按日历时间）。 */
  ratePerYear: number | null;
  /** 修复时间（小时）。公开数据只含修理时间，不含等备件和人员到场。 */
  mttrHours: number | null;
  /** 这一行的修复时间已经是从故障到恢复的全程（市电、市政补水由供方恢复；假设值按全程给；现网数据由用户说明），用的时候不再加“到场和备件等待”。 */
  mttrIncludesWait?: boolean;
  /** 按需动作失败概率（起动、切换、合闸一次失败的概率）。 */
  failOnDemand: number | null;
  level: Level; refs: string[]; note: string;
}
const row = (id: string, name: string, ratePerYear: number | null, mttrHours: number | null, failOnDemand: number | null, level: Level, refs: string[], note: string): FieldRow => ({ id, name, ratePerYear, mttrHours, failOnDemand, level, refs, note });
const S = (id: string) => { const s = SOURCE[id]; if (!s) throw new Error(`field-data：public-sources.json 里没有 ${id}`); return s; };
/** 直接采用一条公开来源的数。 */
const from = (id: string, name: string, ref: string, note = '', o: Partial<FieldRow> = {}): FieldRow => { const s = S(ref); return { id, name, ratePerYear: s.failureRatePerYear, mttrHours: s.mttrHours, failOnDemand: s.failOnDemand, level: s.verified, refs: [ref], note, ...o }; };

const KFT_PER_KM = 3.281;
const BASE: FieldRow[] = [
  // ---------- 外电与中压 ----------
  from('grid', '公用电网（10kV 用户口径）', 'cn-nea-2024-saidi-national', '全国用户平均停电次数和每次时长，含计划停电，是上限；数据中心的专线双回路会好得多，没有查到公开数字', { mttrIncludesWait: true }),
  row('hv-station', '220 / 110kV 变电站整站失电', 0.05, 4, null, 'assumed', [], '没有查到公开数据。按 20 年一遇、4 小时恢复假设'),
  row('mvf', '10kV 进线回路（电缆 + 上级开关）', +(S('prep-cable-601-15kv-below').failureRatePerYear! * KFT_PER_KM).toFixed(4), S('prep-cable-601-15kv-below').mttrHours, null, 'derived', ['prep-cable-601-15kv-below'], '中压地下电缆每 1000 英尺的故障率 × 假设的 1 公里长度'),
  from('mvb', '10kV 中压母线段（开关柜）', 'prep-swgr-insul-gt5kv', '绝缘母线中压开关柜，不含断路器'),
  from('mv-breaker', '10kV 真空断路器', 'prep-cb-vacuum-gt600a', '运行期故障；拒动概率见中压母联'),
  row('mvt-sop', '中压母联误动（误合）', +(S('inl2020-abt-sop').failureRatePerYear! + S('inl2020-crbmv-sop').failureRatePerYear!).toFixed(5), S('prep-cb-vacuum-gt600a').mttrHours, null, 'derived', ['inl2020-abt-sop', 'inl2020-crbmv-sop', 'prep-cb-vacuum-gt600a'], '自动切换装置误动 + 中压断路器误动，两项相加（核电安全级设备的统计；切换装置那一项是 0 次故障的估计值）；修复时间取中压真空断路器那一行。误合以后是否一定把两段都带垮，没有公开数据'),
  row('mvt', '中压母联自投', null, null, +(S('inl2020-abt-ff').failOnDemand! + S('inl2020-crbmv-ftoc').failOnDemand!).toFixed(5), 'derived', ['inl2020-abt-ff', 'inl2020-crbmv-ftoc'], '自动切换装置失败 + 中压断路器拒合，两项相加。核电安全级设备的统计，商用设备没有查到公开数据'),
  // ---------- 供电单元 ----------
  from('tx', '干式变压器（10 / 0.4kV，约 3MVA）', 'prep-xfmr-dry-aircooled-1500-3000', '原表这一行没有修复时间，修复时间取干式隔离变压器那一行', { mttrHours: S('prep-xfmr-dry-isolation').mttrHours, refs: ['prep-xfmr-dry-aircooled-1500-3000', 'prep-xfmr-dry-isolation'], level: 'derived' }),
  row('lvt', '低压母联合闸', null, null, +(S('inl2020-abt-ff').failOnDemand! + S('inl2020-crb480-ftoc').failOnDemand!).toFixed(5), 'derived', ['inl2020-abt-ff', 'inl2020-crb480-ftoc'], '自动切换装置失败 + 480V 断路器拒合。核电安全级设备的统计'),
  row('lvt-sop', '低压母联误动（误合）', +(S('inl2020-abt-sop').failureRatePerYear! + S('inl2020-crb480-sop').failureRatePerYear!).toFixed(5), S('prep-cb-drawout-gt600a').mttrHours, null, 'derived', ['inl2020-abt-sop', 'inl2020-crb480-sop', 'prep-cb-drawout-gt600a'], '自动切换装置误动 + 480V 断路器误动，两项相加（核电安全级设备的统计）；修复时间取低压抽出式断路器那一行'),
  from('ups', 'UPS 模块（单台）', 'prep-ups-small', '美军数据库里的小型 UPS。厂商建模常用的取值高得多（0.32 次/年、8 小时，见 apc75-ups-nobypass），差别来自是否计入旁路和假设的不同；大型模块化 UPS 没有查到独立的现场统计', { refs: ['prep-ups-small', 'apc75-ups-nobypass'] }),
  from('ups-inv', 'UPS 逆变器', 'prep-inverter', '美军数据库里的逆变器（全部类型），样本只有 2 次故障'),
  from('ups-bypass', 'UPS 静态旁路切换', 'apc75-bypass-fail', '厂商白皮书写的“行业平均”，没有样本量'),
  from('bat', '蓄电池组', 'prep-battery-vrla-gel', '阀控铅酸电池的数。图纸上没有写电池类型（用户给的布置说屋面是锂电池）；锂电池没有查到公开的失效率，只有“锂电是火灾上升的促成因素”这类定性结论', { level: 'derived' }),
  row('bw', '母线槽 / 插接箱', +(S('prep-busduct').failureRatePerYear! * 2).toFixed(5), 8, null, 'derived', ['prep-busduct'], '母线槽每 100 英尺的故障率 × 假设的 200 英尺；原表没有修复时间，8 小时是假设。插接箱没有查到公开数据'),
  from('lv-breaker', '低压抽出式断路器', 'prep-cb-drawout-gt600a'),
  // ---------- 后备电源 ----------
  from('gen-run', '柴油发电机（备用机组，运行期）', 'prep-dg-packaged-standby', '成套备用机组，按日历时间。另一种口径是每运行小时（核电 1.18E-3 / 运行小时）', { refs: ['prep-dg-packaged-standby', 'inl2020-edg-ftr'] }),
  from('gen-start', '柴油发电机起动失败（每次起动）', 'inl2020-edg-fts', '核电安全级机组 0.22%，是高维护水平下的下限。商用良好维护 0.13%（起动次数是外推的）；维护较差的一组数据 1.65%；IEEE 493 工业口径 1.35%（转引）', { refs: ['inl2020-edg-fts', 'marqusee-fehr-fts', 'marqusee-hk-fts', 'apc75-dg'] }),
  from('gen-load', '柴油发电机带载首小时失败', 'inl2020-edg-ftlr', '只覆盖起动后第一小时'),
  row('genbus', '柴发并机母线 / 并机柜', +(S('prep-swgr-insul-gt5kv').failureRatePerYear! + S('prep-dg-control-panel').failureRatePerYear!).toFixed(5), S('prep-swgr-insul-gt5kv').mttrHours, null, 'derived', ['prep-swgr-insul-gt5kv', 'prep-dg-control-panel'], '中压开关柜 + 发电机控制屏两项相加。并机柜本身没有查到公开数据'),
  from('fuel', '储油罐', 'prep-tank-fuel'),
  // ---------- 制冷 ----------
  row('tower', '冷却塔（塔体 + 风机）', +(S('prep-cooling-tower-evap').failureRatePerYear! + S('prep-fan-propeller').failureRatePerYear! + S('prep-motor-induction-le600v').failureRatePerYear!).toFixed(5), S('prep-fan-propeller').mttrHours, S('inl2020-ctf-fts-ns').failOnDemand, 'derived', ['prep-cooling-tower-evap', 'prep-fan-propeller', 'prep-motor-induction-le600v', 'inl2020-ctf-fts-ns'], '蒸发式塔体 + 螺旋桨风机 + 电机三项相加；修复时间取风机那一行；起动失败是备用冷却塔风机的数'),
  row('pump', '水泵（泵 + 电机 + 变频器）', +(S('prep-pump-centrifugal-integral').failureRatePerYear! + S('prep-vfd').failureRatePerYear!).toFixed(5), S('prep-vfd').mttrHours, S('inl2020-mdp-fts-ns').failOnDemand, 'derived', ['prep-pump-centrifugal-integral', 'prep-vfd', 'inl2020-mdp-fts-ns'], '带驱动的离心泵 + 变频器；修复时间取较长的变频器那一行；起动失败是备用电动泵的数'),
  from('hx', '板式换热器', 'prep-hx-water-water', '原表没有板换，用水-水换热器代替（131.5 台·年里 0 次故障，表里给的是上限估计）；修复时间取换热器合计那一行', { mttrHours: S('prep-hx-all').mttrHours, refs: ['prep-hx-water-water', 'prep-hx-all'], level: 'derived' }),
  row('hm-static', '水力模块的板换和阀组（不含泵）', +(S('prep-hx-water-water').failureRatePerYear! + 2 * S('prep-valve-operator-electric').failureRatePerYear!).toFixed(5), S('prep-valve-operator-electric').mttrHours, null, 'derived', ['prep-hx-water-water', 'prep-valve-operator-electric'], '一台水-水换热器 + 假设的 2 个电动阀执行器；修复时间取电动阀执行器那一行。阀门个数图纸上看不清，是假设'),
  row('hm', '水力模块泵组（冷冻泵 + 冷却泵 + 板换）', +((S('prep-pump-centrifugal-integral').failureRatePerYear! + S('prep-vfd').failureRatePerYear!) * 2 + S('prep-hx-water-water').failureRatePerYear!).toFixed(5), S('prep-vfd').mttrHours, S('inl2020-mdp-fts-ns').failOnDemand, 'derived', ['prep-pump-centrifugal-integral', 'prep-vfd', 'prep-hx-water-water', 'inl2020-mdp-fts-ns'], '两台泵（各带变频器）+ 一台换热器相加'),
  row('tmu', 'TMU / CDU（单台）', +(S('prep-pump-centrifugal-integral').failureRatePerYear! + S('prep-vfd').failureRatePerYear! + S('prep-hx-water-water').failureRatePerYear!).toFixed(5), S('prep-vfd').mttrHours, null, 'derived', ['prep-pump-centrifugal-integral', 'prep-vfd', 'prep-hx-water-water'], '没有查到液冷分配单元的公开现场数据（厂商只给标称 MTBF 10～25 万小时）。这里用一台泵 + 变频器 + 换热器拼出来'),
  row('tmu-common', 'TMU 组的公共部分（集管、控制）', +(S('prep-control-panel-hvac').failureRatePerYear! + S('prep-pipe-water-4-8in').failureRatePerYear!).toFixed(5), S('prep-pipe-all').mttrHours, null, 'derived', ['prep-control-panel-hvac', 'prep-pipe-water-4-8in', 'prep-pipe-all'], '控制屏 + 一段水管相加；冷板和快接头的泄漏率没有查到公开数字'),
  row('fw', '风墙（风机 + 盘管）', +(S('prep-fan-all').failureRatePerYear! + S('prep-fcu-coil').failureRatePerYear!).toFixed(5), S('prep-fan-all').mttrHours, S('inl2020-fan-fts-nr').failOnDemand, 'derived', ['prep-fan-all', 'prep-fcu-coil', 'inl2020-fan-fts-nr'], '风机 + 水冷盘管相加。风墙整机没有查到公开数据'),
  from('water', '市政补水', 'cheung2019-water-utility', '一篇论文里转引的市政供水数据；修复时间是供水方恢复供水的时间', { mttrIncludesWait: true }),
  from('pipe', '一次侧水管（每 100 英尺）', 'prep-pipe-water-8-12in', '原表这一行没有修复时间，取管道合计那一行', { mttrHours: S('prep-pipe-all').mttrHours, refs: ['prep-pipe-water-8-12in', 'prep-pipe-all'], level: 'derived' }),
  from('valve', '电动阀（阀体 + 执行器）', 'prep-valve-operator-electric', '只算执行器；阀体的故障率低一个量级'),
  from('bms', '群控 / 动环监控系统', 'prep-control-system-gt1k', '美军数据库里 1000 点以上的控制系统'),
  // ---------- 下一代才有的设备 ----------
  from('chiller', '冷水机组（离心式）', 'prep-chiller-centrifugal', '起动失败取核电常运行机组的数', { failOnDemand: S('inl2020-chiller-fts').failOnDemand, refs: ['prep-chiller-centrifugal', 'inl2020-chiller-fts'] }),
  row('sst', '固态变压器 SST', 0.05, 24, null, 'assumed', [], '新形态设备，没有长期运行数据'),
  row('bbu', '侧柜 BBU / CBU', 0.02, 2, null, 'assumed', [], '新形态设备，没有长期运行数据；沿用阀控铅酸电池组的量级'),
  row('cbu', '侧柜 CBU（超级电容模组）', 0.02, 2, null, 'assumed', [], '新形态设备，没有长期运行数据；容量随温度和循环衰减的速度没有公开数据，量级沿用 BBU 那一行'),
  row('bess', '园区构网型储能', 0.1, 24, 0.01, 'assumed', [], '新形态设备，没有长期运行数据。按需失败概率指市电失压后黑启动 / 构网建立电压这一次失败，1% 是假设'),
  row('dcbus', '800V 直流母线段', 0.005, 8, null, 'assumed', [], '新形态设备，没有长期运行数据；量级参照交流母线槽那一行，直流电弧更难熄灭，取得比它高'),
  row('sscb', '800V 固态断路器（支路保护）', 0.01, 4, 0.001, 'assumed', [], '新形态设备，没有长期运行数据。故障率指误跳（每台每年），按需失败概率指支路短路时没有切除（拒动），都是假设'),
  row('dcdc', '柜内 DC/DC 电源模块（800V → 50V）', 0.05, 2, null, 'assumed', [], '新形态设备，没有长期运行数据；每柜电源框按 6 个模块 5 用 1 备，也是假设'),
  row('spray', '空冷岛绝热喷淋（喷淋泵 + 阀组）', +(S('prep-pump-centrifugal-integral').failureRatePerYear! + S('prep-valve-operator-electric').failureRatePerYear!).toFixed(5), S('prep-valve-operator-electric').mttrHours, S('inl2020-mdp-fts-ns').failOnDemand, 'derived', ['prep-pump-centrifugal-integral', 'prep-valve-operator-electric', 'inl2020-mdp-fts-ns'], '一台喷淋泵 + 一个电动阀执行器相加；起动失败借用备用电动泵的数。空冷岛有没有绝热喷淋、喷淋能把进风温度降多少都没有查到公开资料，是假设；喷嘴结垢和水质没有算'),
  row('tes', '蓄冷罐（罐体 + 充放冷阀组）', +(2 * S('prep-valve-operator-electric').failureRatePerYear!).toFixed(5), S('prep-valve-operator-electric').mttrHours, null, 'derived', ['prep-valve-operator-electric'], '按 2 个电动阀执行器算，罐体本身不计；阀门个数是假设'),
  row('riser-iso', '立管隔离与互带（关断故障的一对，其余立管带走全部热量）', null, null, 0.1, 'assumed', [], '阀门和分段在另一张系统图上，本册没有；“十次里九次能隔离并带得动”是本项目的假设，和可用度模型里这一项的取值一致'),
  row('tmu-redund', '下一代 TMU 的冗余接管（备用控制器 + 另一路供电）', null, null, 0.05, 'assumed', [], '厂商口径是双路供电、关键器件冗余；“接住 95%”是本项目的假设，没有独立验证'),
  row('sec', '二次侧环路（集管、软管、快接头）', 0.05, 4, null, 'assumed', [], '冷板和快接头的泄漏率没有查到公开数字，是假设'),
  row('dry', '干冷器（空冷岛）', +(S('prep-fan-propeller').failureRatePerYear! + S('prep-motor-induction-le600v').failureRatePerYear!).toFixed(5), S('prep-fan-propeller').mttrHours, S('inl2020-ctf-fts-ns').failOnDemand, 'derived', ['prep-fan-propeller', 'prep-motor-induction-le600v', 'inl2020-ctf-fts-ns'], '按风机 + 电机算，没有塔体；起动失败借用备用冷却塔风机的数'),
];

/** 覆盖文件里的一条：按 id 覆盖一行里给出的字段，没给的字段沿用原值。格式和示例见 docs/design/15。 */
export type FieldOverride = { id: string } & Partial<Pick<FieldRow, 'ratePerYear' | 'mttrHours' | 'failOnDemand' | 'mttrIncludesWait' | 'note'>>;
const NUM_KEYS = ['ratePerYear', 'mttrHours', 'failOnDemand'] as const;
const KEY_NAME: Record<(typeof NUM_KEYS)[number], string> = { ratePerYear: '故障率', mttrHours: '修复时间', failOnDemand: '按需失败概率' };
/** 覆盖文件里有哪些问题（不存在的 id、取值不合理、重复）。空数组 = 没有问题。 */
export function checkOverrides(base: FieldRow[], overrides: unknown): string[] {
  if (overrides == null) return [];
  if (!Array.isArray(overrides)) return ['覆盖文件应当是一个数组'];
  const ids = new Set(base.map((r) => r.id)), seen = new Set<string>(), out: string[] = [];
  for (const o of overrides as FieldOverride[]) {
    if (!o || typeof o.id !== 'string') { out.push('有一条没有 id'); continue; }
    if (!ids.has(o.id)) out.push(`${o.id}：数据表里没有这个编号`);
    if (seen.has(o.id)) out.push(`${o.id}：出现了两次，后一条生效`);
    seen.add(o.id);
    for (const k of NUM_KEYS) { const v = o[k]; if (v === undefined || v === null) continue;
      if (typeof v !== 'number' || !isFinite(v) || v < 0 || (k === 'failOnDemand' && v > 1)) out.push(`${o.id}：${KEY_NAME[k]}（${k}）取值不合理，这个字段不覆盖`); }
  }
  return out;
}
/** 把用户的现网数据盖到数据表上：按 id 覆盖给出的字段，这一行的来历改成“现网数据”，出处清空（不再指向公开文献）。
 *  不存在的 id 和不合理的取值跳过（checkOverrides 会报出来）；null 表示“这一项没有数”。纯函数，不改输入。 */
export function applyOverrides(base: FieldRow[], overrides: unknown): FieldRow[] {
  if (!Array.isArray(overrides)) return base;
  const by = new Map<string, FieldOverride>(); for (const o of overrides as FieldOverride[]) if (o && typeof o.id === 'string') by.set(o.id, o);
  return base.map((r) => {
    const o = by.get(r.id); if (!o) return r;
    const next: FieldRow = { ...r }, changed: string[] = [];
    for (const k of NUM_KEYS) { const v = o[k]; if (v === undefined) continue;
      if (v !== null && (typeof v !== 'number' || !isFinite(v) || v < 0 || (k === 'failOnDemand' && v > 1))) continue;
      next[k] = v; changed.push(KEY_NAME[k]); }
    if (typeof o.mttrIncludesWait === 'boolean') next.mttrIncludesWait = o.mttrIncludesWait;
    if (!changed.length && o.note === undefined && o.mttrIncludesWait === undefined) return r;
    const kept = NUM_KEYS.filter((k) => o[k] === undefined && r[k] != null).map((k) => KEY_NAME[k]);
    return { ...next, level: 'user', refs: [], note: `${o.note ?? '用户提供的现网数据'}${changed.length ? `（覆盖了${changed.join('、')}` + (kept.length ? `；${kept.join('、')}沿用原值：${LEVEL_NAME[r.level]}` : '') + '）' : ''}` };
  });
}
/** 用户的现网数据：data/field-data.override.json 存在时按 id 覆盖，级别标成“现网数据”。格式见 docs/design/15。 */
const overrides = Object.values(import.meta.glob('../../data/field-data.override.json', { eager: true, import: 'default' }))[0];
/** 覆盖文件里的问题，页面的来源清单会列出来。 */
export const OVERRIDE_PROBLEMS = checkOverrides(BASE, overrides);
/** 没有被覆盖的原表（公开数据 + 假设）。 */
export const FIELD_BASE: FieldRow[] = BASE;
export const FIELD_ROWS: FieldRow[] = applyOverrides(BASE, overrides);
export const FIELD: Record<string, FieldRow> = Object.fromEntries(FIELD_ROWS.map((r) => [r.id, r]));
/** 多少年一遇（1 / 故障率）。 */
export const mtbfYears = (id: string) => { const r = FIELD[id]; return r?.ratePerYear ? 1 / r.ratePerYear : null; };
/** 一条取值的出处，写成一行字：给页面上的小角标用。 */
export const citeOf = (id: string): string => { const r = FIELD[id]; if (!r) return ''; const src = r.refs.map((x) => SOURCE[x]?.source).filter(Boolean).join('；'); return `${LEVEL_NAME[r.level]}${src ? `：${src}` : ''}${r.note ? `。${r.note}` : ''}`; };

// ---------- 取用：可靠性模型、故障库、仿真都走这几个函数 ----------
/** 到场和备件等待（小时）。假设：公开数据的修复时间只含修理，不含人员到场、诊断、等备件；这里统一加 4 小时。
 *  厂商白皮书建模时用的也是“4 小时到场 + 4 小时修理”（APC 白皮书 75，见 public-sources.json 的 apc75-ups-nobypass）。拿到现网的响应时间后改这一个数。 */
export const LOGISTICS_HOURS = 4;
const need = (id: string): FieldRow => { const r = FIELD[id]; if (!r) throw new Error(`field-data：数据表里没有 ${id}`); return r; };
/** 运行期故障率（次 / 年 / 台）。这一项没有数就报错：调用处写错了编号。 */
export const rateOf = (id: string): number => { const v = need(id).ratePerYear; if (v == null || v <= 0) throw new Error(`field-data：${id} 没有故障率`); return v; };
/** 按需动作一次失败的概率。 */
export const failOnDemandOf = (id: string): number => { const v = need(id).failOnDemand; if (v == null) throw new Error(`field-data：${id} 没有按需失败概率`); return v; };
/** 从故障到修好要多久（小时）= 修理时间 + 到场和备件等待。假设值和“已含等待”的行不再加等待。 */
export const repairHoursOf = (id: string): number => { const r = need(id); if (r.mttrHours == null) throw new Error(`field-data：${id} 没有修复时间`); return +(r.mttrHours + (r.level === 'assumed' || r.mttrIncludesWait ? 0 : LOGISTICS_HOURS)).toFixed(2); };
/** 修复时间怎么来的，写成一句话。 */
export const repairNoteOf = (id: string): string => { const r = need(id); return r.level === 'assumed' ? `${r.mttrHours} 小时（假设，含等待）` : r.mttrIncludesWait ? `${r.mttrHours} 小时（${LEVEL_NAME[r.level]}，已是全程）` : `修理 ${r.mttrHours} 小时（${LEVEL_NAME[r.level]}）+ 到场和备件等待 ${LOGISTICS_HOURS} 小时（假设）`; };
/** n 台里至少 k 台同时失败的概率（各台独立，单台失败概率 p）：二项分布。 */
export function atLeastFail(n: number, k: number, p: number): number {
  let below = 0, c = 1;                                  // c = C(n, i)
  for (let i = 0; i < k; i++) { below += c * p ** i * (1 - p) ** (n - i); c = (c * (n - i)) / (i + 1); }
  return Math.max(0, 1 - below);
}
/** 备用设备定期试验的间隔（小时）。假设：每月一次。备用件坏了平时看不出来，要到下一次试验才发现，平均潜伏半个间隔。 */
export const TEST_INTERVAL_HOURS = 730;
/** 备用设备“需要时正好不可用”的概率 = 故障率 ×（潜伏的半个试验间隔 + 修复时间）。 */
export const standbyUnavailability = (id: string): number => (rateOf(id) * (TEST_INTERVAL_HOURS / 2 + repairHoursOf(id))) / 8760;
/** 按需失败概率写成日志和页面里的一句话，带上来历：“公开统计每次失败概率约 0.40%”。 */
export const demandText = (id: string): string => { const r = need(id), p = failOnDemandOf(id) * 100; return `${r.level === 'assumed' ? '假设' : r.level === 'user' ? '现网数据' : '公开统计'}每次失败概率约 ${p >= 1 ? p.toFixed(1) : p.toFixed(2)}%`; };

/** 公开的事故复盘：设施多久恢复、服务多久恢复。 */
export interface Incident { id: string; date: string; operator: string; site: string; category: 'cooling' | 'power' | 'fire' | 'other'; cause: string; facilityRecoveryHours: number | null; serviceRecoveryHours: number | null; source: string; url: string; verified: 'original' | 'secondary' }
export const INCIDENTS = INCIDENTS_RAW as Incident[];
/** 公开的宕机统计（原因占比、时长分布）。 */
export interface OutageStat { id: string; metric: string; dataYear: number; values: Record<string, number>; source: string; url: string; verified: 'original' | 'secondary'; note: string }
export const OUTAGE_STATS = OUTAGE_RAW as OutageStat[];
/** 事故复盘里某一类事故的恢复时间：中位数和范围（小时）。 */
export function recoveryOf(category: Incident['category'], which: 'facilityRecoveryHours' | 'serviceRecoveryHours' = 'facilityRecoveryHours') {
  const v = INCIDENTS.filter((i) => i.category === category && i[which] != null).map((i) => i[which] as number).sort((a, b) => a - b);
  return v.length ? { n: v.length, median: v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2, min: v[0], max: v[v.length - 1] } : null;
}
