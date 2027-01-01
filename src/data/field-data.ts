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
  from('grid', '公用电网（10kV 用户口径）', 'cn-nea-2024-saidi-national', '全国用户平均停电次数和每次时长，含计划停电，是上限；数据中心的专线双回路会好得多，没有查到公开数字'),
  row('hv-station', '220 / 110kV 变电站整站失电', 0.05, 4, null, 'assumed', [], '没有查到公开数据。按 20 年一遇、4 小时恢复假设'),
  row('mvf', '10kV 进线回路（电缆 + 上级开关）', +(S('prep-cable-601-15kv-below').failureRatePerYear! * KFT_PER_KM).toFixed(4), S('prep-cable-601-15kv-below').mttrHours, null, 'derived', ['prep-cable-601-15kv-below'], '中压地下电缆每 1000 英尺的故障率 × 假设的 1 公里长度'),
  from('mvb', '10kV 中压母线段（开关柜）', 'prep-swgr-insul-gt5kv', '绝缘母线中压开关柜，不含断路器'),
  from('mv-breaker', '10kV 真空断路器', 'prep-cb-vacuum-gt600a', '运行期故障；拒动概率见中压母联'),
  row('mvt', '中压母联自投', null, null, +(S('inl2020-abt-ff').failOnDemand! + S('inl2020-crbmv-ftoc').failOnDemand!).toFixed(5), 'derived', ['inl2020-abt-ff', 'inl2020-crbmv-ftoc'], '自动切换装置失败 + 中压断路器拒合，两项相加。核电安全级设备的统计，商用设备没有查到公开数据'),
  // ---------- 供电单元 ----------
  from('tx', '干式变压器（10 / 0.4kV，约 3MVA）', 'prep-xfmr-dry-aircooled-1500-3000', '原表这一行没有修复时间，修复时间取干式隔离变压器那一行', { mttrHours: S('prep-xfmr-dry-isolation').mttrHours, refs: ['prep-xfmr-dry-aircooled-1500-3000', 'prep-xfmr-dry-isolation'], level: 'derived' }),
  row('lvt', '低压母联合闸', null, null, +(S('inl2020-abt-ff').failOnDemand! + S('inl2020-crb480-ftoc').failOnDemand!).toFixed(5), 'derived', ['inl2020-abt-ff', 'inl2020-crb480-ftoc'], '自动切换装置失败 + 480V 断路器拒合。核电安全级设备的统计'),
  from('ups', 'UPS 模块（单台）', 'prep-ups-small', '美军数据库里的小型 UPS。厂商建模常用的取值高得多（0.32 次/年、8 小时，见 apc75-ups-nobypass），差别来自是否计入旁路和假设的不同；大型模块化 UPS 没有查到独立的现场统计', { refs: ['prep-ups-small', 'apc75-ups-nobypass'] }),
  from('ups-bypass', 'UPS 静态旁路切换', 'apc75-bypass-fail', '厂商白皮书写的“行业平均”，没有样本量'),
  from('bat', '蓄电池组', 'prep-battery-vrla-gel', '阀控铅酸电池的数。现场用的是锂电，锂电没有查到公开的失效率，只有“锂电是火灾上升的促成因素”这类定性结论', { level: 'derived' }),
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
  row('hm', '水力模块泵组（冷冻泵 + 冷却泵 + 板换）', +((S('prep-pump-centrifugal-integral').failureRatePerYear! + S('prep-vfd').failureRatePerYear!) * 2 + S('prep-hx-water-water').failureRatePerYear!).toFixed(5), S('prep-vfd').mttrHours, S('inl2020-mdp-fts-ns').failOnDemand, 'derived', ['prep-pump-centrifugal-integral', 'prep-vfd', 'prep-hx-water-water', 'inl2020-mdp-fts-ns'], '两台泵（各带变频器）+ 一台换热器相加'),
  row('tmu', 'TMU / CDU（单台）', +(S('prep-pump-centrifugal-integral').failureRatePerYear! + S('prep-vfd').failureRatePerYear! + S('prep-hx-water-water').failureRatePerYear!).toFixed(5), S('prep-vfd').mttrHours, null, 'derived', ['prep-pump-centrifugal-integral', 'prep-vfd', 'prep-hx-water-water'], '没有查到液冷分配单元的公开现场数据（厂商只给标称 MTBF 10～25 万小时）。这里用一台泵 + 变频器 + 换热器拼出来'),
  row('tmu-common', 'TMU 组的公共部分（集管、控制）', +(S('prep-control-panel-hvac').failureRatePerYear! + S('prep-pipe-water-4-8in').failureRatePerYear!).toFixed(5), S('prep-pipe-all').mttrHours, null, 'derived', ['prep-control-panel-hvac', 'prep-pipe-water-4-8in', 'prep-pipe-all'], '控制屏 + 一段水管相加；冷板和快接头的泄漏率没有查到公开数字'),
  row('fw', '风墙（风机 + 盘管）', +(S('prep-fan-all').failureRatePerYear! + S('prep-fcu-coil').failureRatePerYear!).toFixed(5), S('prep-fan-all').mttrHours, S('inl2020-fan-fts-nr').failOnDemand, 'derived', ['prep-fan-all', 'prep-fcu-coil', 'inl2020-fan-fts-nr'], '风机 + 水冷盘管相加。风墙整机没有查到公开数据'),
  from('water', '市政补水', 'cheung2019-water-utility', '一篇论文里转引的市政供水数据'),
  from('pipe', '一次侧水管（每 100 英尺）', 'prep-pipe-water-8-12in', '原表这一行没有修复时间，取管道合计那一行', { mttrHours: S('prep-pipe-all').mttrHours, refs: ['prep-pipe-water-8-12in', 'prep-pipe-all'], level: 'derived' }),
  from('valve', '电动阀（阀体 + 执行器）', 'prep-valve-operator-electric', '只算执行器；阀体的故障率低一个量级'),
  from('bms', '群控 / 动环监控系统', 'prep-control-system-gt1k', '美军数据库里 1000 点以上的控制系统'),
  // ---------- 下一代才有的设备 ----------
  from('chiller', '冷水机组（离心式）', 'prep-chiller-centrifugal', '起动失败取核电常运行机组的数', { failOnDemand: S('inl2020-chiller-fts').failOnDemand, refs: ['prep-chiller-centrifugal', 'inl2020-chiller-fts'] }),
  row('sst', '固态变压器 SST', 0.05, 24, null, 'assumed', [], '新形态设备，没有长期运行数据'),
  row('bbu', '侧柜 BBU / CBU', 0.02, 2, null, 'assumed', [], '新形态设备，没有长期运行数据；沿用阀控铅酸电池组的量级'),
  row('bess', '园区构网型储能', 0.1, 24, 0.01, 'assumed', [], '新形态设备，没有长期运行数据'),
  row('dry', '干冷器（空冷岛）', +(S('prep-fan-propeller').failureRatePerYear! + S('prep-motor-induction-le600v').failureRatePerYear!).toFixed(5), S('prep-fan-propeller').mttrHours, null, 'derived', ['prep-fan-propeller', 'prep-motor-induction-le600v'], '按风机 + 电机算，没有塔体'),
];

/** 用户的现网数据：data/field-data.override.json 存在时按 id 覆盖，级别标成“现网数据”。格式见 docs/design/15。 */
const overrides = Object.values(import.meta.glob('../../data/field-data.override.json', { eager: true, import: 'default' }))[0] as Partial<FieldRow>[] | undefined;
export const FIELD_ROWS: FieldRow[] = BASE.map((r) => { const o = overrides?.find((x) => x.id === r.id); return o ? { ...r, ...o, id: r.id, level: 'user' as Level, note: o.note ?? '用户提供的现网数据' } : r; });
export const FIELD: Record<string, FieldRow> = Object.fromEntries(FIELD_ROWS.map((r) => [r.id, r]));
/** 多少年一遇（1 / 故障率）。 */
export const mtbfYears = (id: string) => { const r = FIELD[id]; return r?.ratePerYear ? 1 / r.ratePerYear : null; };
/** 一条取值的出处，写成一行字：给页面上的小角标用。 */
export const citeOf = (id: string): string => { const r = FIELD[id]; if (!r) return ''; const src = r.refs.map((x) => SOURCE[x]?.source).filter(Boolean).join('；'); return `${LEVEL_NAME[r.level]}${src ? `：${src}` : ''}${r.note ? `。${r.note}` : ''}`; };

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
