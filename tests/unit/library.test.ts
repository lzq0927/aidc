// 故障模式库和可靠性机制库的结构检查
import { describe, expect, it } from 'vitest';
import { FAULT_MODES, MECHANISMS, MODE, MECH, MCLASS, LAYERS, MODE_OF_TYPE, MODE_OF_TYPE_G2, forGen, tDemo } from '../../src/data/library.ts';
import { FIELD } from '../../src/data/field-data.ts';

const AT = ['core', 'npu', 'node', 'opt', 'l1', 'sfu', 'l2', 'rack', 'job', 'ic', 'sto', 'mgmt', 'ups', 'tx', 'utility', 'gen', 'cdu', 'pump', 'chiller', 'tower', 'riser',
  'bat', 'bw', 'lvt', 'mvf', 'mvb', 'mvt', 'genbus', 'cups', 'fw', 'water',
  'psu', 'scb', 'cbu', 'bess', 'spray', 'tes', 'hm', 'sec'];   // 后一行是当前一代按图纸新增的设施部件

/** 当前一代适用的故障模式。 */
const G1M = forGen(FAULT_MODES, 'gen1');
/** 原来两代共用、下一代有了自己的条目以后划归当前一代的 7 条（设备本身只有当前一代有）。 */
const LEGACY_SHARED = ['UPS-hard', 'UPSINV-hard', 'TX-hard', 'CDU-hard', 'PUMP-hard', 'CHILLER-hard', 'TOWER-hard'];

describe('故障模式库', () => {
  it('下一代适用 46 条：29 条两代共用 + 17 条下一代专有；专有的都是设施故障，没有 FIT', () => {
    const g2 = forGen(FAULT_MODES, 'gen2'), own = g2.filter((m) => m.gen === 'gen2');
    expect(g2).toHaveLength(46); expect(own).toHaveLength(17); expect(FAULT_MODES.filter((m) => m.gen === 'gen1')).toHaveLength(19);
    for (const m of own) { expect(['power', 'cooling']).toContain(m.layer); expect(m.fit).toBeNull(); }
    expect(own.filter((m) => !m.field).map((m) => m.id)).toEqual(['DCSHORT-hard']);   // 直流支路的短路率没有查到公开数据，也没有合适的行可借用
  });
  it('48 条（42 条取自 ReMAP 和设施模型，其中 11 条是当前一代按图纸新增的设施故障、2 条是补可用度模型缺口的计算柜漏液和立管；6 条取自官方故障快恢清单），标识唯一', () => { expect(G1M).toHaveLength(48); expect(Object.keys(MODE)).toHaveLength(FAULT_MODES.length); expect(FAULT_MODES.filter((m) => m.gen === 'gen1' && !LEGACY_SHARED.includes(m.id) && m.id !== 'CABLEAK-hard')).toHaveLength(11); expect(FAULT_MODES.filter((m) => m.src?.startsWith('官方'))).toHaveLength(6); });
  it('层、注入位置、类型都在已知范围内', () => {
    const layers = LAYERS.map((l) => l.id);
    for (const m of FAULT_MODES) { expect(layers).toContain(m.layer); expect(AT).toContain(m.at); expect(['hard', 'slow', 'sdc']).toContain(m.type); }
  });
  it('设施级条目和官方清单里新补的对象没有 FIT，其余都有', () => {
    for (const m of FAULT_MODES) (m.layer === 'power' && m.at !== 'rack') || m.layer === 'cooling' || m.src?.startsWith('官方') ? expect(m.fit).toBeNull() : expect(m.fit).toBeGreaterThan(0);
  });
  it('亚健康模式的速度系数在 0 和 1 之间', () => { for (const m of FAULT_MODES) if (m.type === 'slow') { expect(m.slow).toBeGreaterThan(0); expect(m.slow).toBeLessThan(1); } });
  it('点设备注入时用的默认模式都存在，而且注入位置就是这种部件', () => { for (const [type, id] of [...Object.entries(MODE_OF_TYPE), ...Object.entries(MODE_OF_TYPE_G2)]) { expect(MODE[id]).toBeDefined(); expect(MODE[id].at).toBe(type); }
    for (const id of Object.values(MODE_OF_TYPE_G2)) expect(MODE[id].gen, id).toBe(id === 'RISER-hard' ? undefined : 'gen2'); });   // 立管故障两代共用
  it('设施级条目指向设施可靠性数据表：每台每年次数 / 按需失败概率 / 修复时间由表给出，和每卡等效 FIT 分开', () => {
    const fac = G1M.filter((m) => (m.layer === 'power' && m.at !== 'rack') || m.layer === 'cooling');
    expect(fac).toHaveLength(22); expect(fac.filter((m) => m.field)).toHaveLength(21);   // UPS 并机系统没有查到公开数据
    for (const m of FAULT_MODES) {
      if (!m.field) { expect(m.perYear, m.id).toBeNull(); expect(m.onDemand).toBeNull(); expect(m.repairHours).toBeNull(); continue; }
      expect(m.fit, m.id).toBeNull(); expect(FIELD[m.field], m.id).toBeTruthy();
      expect(m.perYear).toBe(FIELD[m.field].ratePerYear); expect(m.onDemand).toBe(FIELD[m.field].failOnDemand); expect(m.perYear != null || m.onDemand != null, m.id).toBe(true);
    }
    expect(MODE['MVT-hard'].onDemand).toBeCloseTo(0.00397, 5); expect(MODE['MVT-hard'].perYear).toBeNull();   // 拒动：只有按需失败概率
    expect(MODE['TX-hard'].perYear).toBe(0.00061); expect(MODE['UPSMOD-hard'].repairHours).toBe(6);
  });
  it('每一条都写了现象和影响', () => { for (const m of FAULT_MODES) { expect(m.symptom, m.id).toBeTruthy(); expect(m.effect, m.id).toBeTruthy(); } });
});

describe('可靠性机制库', () => {
  it('当前一代 41 条、下一代 42 条（34 条两代共用），标识唯一', () => {
    expect(forGen(MECHANISMS, 'gen1')).toHaveLength(41); expect(forGen(MECHANISMS, 'gen2')).toHaveLength(42); expect(MECHANISMS.filter((m) => !m.gen)).toHaveLength(34);
    expect(Object.keys(MECH)).toHaveLength(MECHANISMS.length);
  });
  it('六类的条数', () => {
    const n = (g: 'gen1' | 'gen2') => Object.fromEntries(MCLASS.map((c) => [c.id, forGen(MECHANISMS, g).filter((m) => m.cls === c.id).length]));
    expect(n('gen1')).toEqual({ protect: 18, detect: 6, recover: 8, contain: 5, ckpt: 3, maint: 1 });
    expect(n('gen2')).toEqual({ protect: 19, detect: 6, recover: 8, contain: 5, ckpt: 3, maint: 1 });
  });
  it('成功率和检出率在 0 和 1 之间，耗时为正', () => {
    for (const m of MECHANISMS) { if (m.p != null) { expect(m.p).toBeGreaterThan(0); expect(m.p).toBeLessThanOrEqual(1); } if (m.real != null) expect(m.real).toBeGreaterThan(0); }
  });
  it('你确认过的取值：检查点间隔 10 分钟、加载 5 分钟、集群劣化检测 30 秒', () => {
    expect(MECH['C-CKPT'].real).toBe(600); expect(MECH['R-CKPT'].real).toBe(300); expect(MECH['D-DEGR'].real).toBe(30);
  });
});

describe('时间', () => {
  it('内核用真实时间：tDemo 原样返回', () => { expect(tDemo(0.01)).toBe(0.01); expect(tDemo(14400)).toBe(14400); });
});
