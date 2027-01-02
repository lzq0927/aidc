// 与年均损失分开计算。条件是设施保障已经失效，进入中断或降载。
// 不再乘发生频率、冗余概率，且不把维修时间等同于整座园区停机时间。
import { levels, CAMPUS } from '../model/campus.ts';
import { facilityLoss, facilityOf, RESTART_HOURS, type FacilitySpec, type GenId } from '../remap/aidc-scenario.ts';

export const campusCards = levels()[0].cards;
export interface Recovery {
  rto: number;       // 设施功能恢复目标（分钟）
  delay: number;     // 维修估时之外的额外延误（分钟）
  alternate: number | null; // 另一条经确认的恢复路径从事件开始到可供用的总分钟数
  evidence: string;  // 演练或审核引用，不能独立形成审核结论
}
export const example: Recovery = { rto:60, delay:0, alternate:null, evidence:'' };

export function validRecovery(r: Recovery) {
  const valid = (n:number) => Number.isFinite(n) && n>=0 && n<=525600;
  return valid(r.rto) && r.rto>0 && valid(r.delay) && (r.alternate===null ||
    (valid(r.alternate) && r.alternate>0)) && typeof r.evidence==='string' && r.evidence.length<=240;
}

const hazards = {
  storage: ['储能与热失控', '储能单元过热、绝缘失效或故障向相邻单元扩展。', '温度与绝缘告警、故障单元隔离、消防联动及再投运授权记录'],
  capacitor: ['残余电能', '电容异常发热或断开后仍有危险残压。', '过压与温度保护、残压监测、隔离状态和维护许可记录'],
  dc: ['直流电弧与反送电', '支路短路后选择性保护失效，或储能侧仍向故障点馈电。', '直流分断能力、保护配合、反馈闭锁和区段失电试验记录'],
  bus: ['联锁与故障扩展', '误合、拒动或共用母线故障可能同时影响两路供电。', '保护选择性、联锁闭锁、故障区段隔离和双路独立性试验'],
  generator: ['应急供电共因', '并机控制或带载失败可能使后备电源无法支持关键负荷。', '黑启动与带载试验、并机保护、辅助系统独立性和供冷联动记录'],
  electric: ['电气隔离与失电', '供电保护拒动、误动或辅助电源丢失可能扩大失电影响。', '选择性保护、隔离确认、关键辅助负荷供电和受控停机演练'],
  liquid: ['泄漏与带电接触', '冷却液外泄可能波及带电设备，隔离后局部散热也可能不足。', '检漏覆盖、分区关断、受影响电气区隔离和恢复许可记录'],
  thermal: ['失流与过温', '供冷能力不足或控制链失效可能导致局部过温和保护下电。', '独立流量与温度监测、热惯性试验、降载和受控停机记录'],
} as const;

// 供工程评审用的危险提示。未建立事故概率、人员暴露或 SIL 等级模型。
export function hazardOf(f: FacilitySpec, gen: GenId) {
  const key = f.id==='sn-cbu' ? 'capacitor'
    : ['pod-bat','sn-bbu','bess'].includes(f.id) ? 'storage'
    : ['cool-riser','cool-loop'].includes(f.id) ? 'liquid'
    : f.group==='fac-cooling' ? 'thermal'
    : f.id==='gen-bus' || f.id.includes('tie') || f.id==='mv-bus' ? 'bus'
    : f.group==='fac-backup' ? 'generator'
    : gen==='gen2' && f.group==='fac-power' ? 'dc' : 'electric';
  const [title, threat, required] = hazards[key];
  return {key,title,threat,required};
}

export function consequence(f: FacilitySpec, input: Recovery = example) {
  if (!validRecovery(input)) throw new RangeError('恢复时长或目标超出范围');
  const repair = f.repairHours*60 + input.delay;
  const restore = Math.min(repair, input.alternate ?? Infinity);
  const cardHours = restore/60 * f.blastCards;
  const restart = f.noRestart ? 0 : RESTART_HOURS;
  const taskHours = restart + cardHours/campusCards;
  return {repair,restore,cardHours,restart,taskHours,late: Math.max(0,restore-input.rto),share:f.blastCards/campusCards};
}

export type RecoveryMap = Record<string,Recovery>;
export function impacts(gen: GenId, map: RecoveryMap, measures?: string[]) {
  const byId = new Map(facilityLoss(gen, measures ? {on:new Set(measures)} : {}).rows.map(x=>[x.id,x]));
  return facilityOf(gen).map(spec=>{
    const input = map[spec.id] ?? example;
    return {spec,input, hazard:hazardOf(spec,gen), annual:byId.get(spec.id)!, ...consequence(spec,input)};
  }).sort((a,b)=>b.cardHours-a.cardHours || b.restore-a.restore || a.spec.id.localeCompare(b.spec.id));
}

export const recoveryKey = (gen: GenId) => 'remap-aidc.recovery.v1.'+CAMPUS.layout+'.'+gen;
export function parseRecoveryMap(raw: unknown, gen:GenId):RecoveryMap {
  if (!raw || typeof raw!=='object' || Array.isArray(raw)) return {};
  const validKeys = new Set(facilityOf(gen).map(f=>f.id));
  return Object.fromEntries(Object.entries(raw).filter(([id,v])=>validKeys.has(id) && v && validRecovery(v))
    .map(([id,{rto,delay,alternate,evidence}])=>[id,{rto,delay,alternate,evidence}]));
}
