// T9：读 ReMAP 的真实模型文件、导入报告、拓扑导出、证据包的生成 / 校验 / 复算
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseRemapModel, importReport, applyImport, topologyForRemap, MODE_MAP, REMAP_PARAMS } from '../../src/io/remap.ts';
import { buildEvidence, validateEvidence, recheckEvidence, EVIDENCE_VERSION } from '../../src/io/evidence.ts';
import { FAULT_MODES } from '../../src/data/library.ts';
import { ATLAS950, variant } from '../../src/data/profiles.ts';
import { defaults } from '../../src/sim/flow/ckptflow.ts';
import { COMM_DEFAULTS } from '../../src/sim/flow/comm.ts';
import { parseScenario, serializeScenario } from '../../src/model/scenario.ts';

// ReMAP 默认模型（defaultCoreModel()，2026-12-04 从 D:\code\sys_reliability 生成）
const fixture = () => JSON.parse(readFileSync(new URL('../fixtures/remap-core.default.json', import.meta.url), 'utf8'));

describe('读 ReMAP 模型', () => {
  it('真实模型文件能读：12 个模块、15 条故障模式、29 条措施', () => {
    const m = parseRemapModel(fixture()); expect(m.schemaVersion).toBe('remap-core.v1'); expect(m.modules).toHaveLength(12); expect(m.modes).toHaveLength(15); expect(m.measures).toHaveLength(29);
  });
  it('版本不认识：拒绝', () => expect(() => parseRemapModel({ ...fixture(), schemaVersion: 'remap-core.v9' })).toThrow(/不认识的 ReMAP 模型版本/));
  it('缺字段：指出是哪一个', () => { const f = fixture(); delete f.modes[0].fit; expect(() => parseRemapModel(f)).toThrow(/modes\.0\.fit/); });
  it('文件里措施用到的参数，都在 AIDC 抄的参数清单里（ReMAP 改了定义这里会报）', () => {
    for (const ms of parseRemapModel(fixture()).measures) for (const e of ms.effects) expect(REMAP_PARAMS).toContain(e.param);
  });
  it('对应表里写的 ReMAP 标识，在真实模型里都存在', () => {
    const ids = new Set(parseRemapModel(fixture()).modes.map((m) => m.id));
    for (const r of Object.values(MODE_MAP)) if (r) expect(ids.has(r)).toBe(true);
  });
});

describe('导入报告', () => {
  const rep = importReport(parseRemapModel(fixture()), FAULT_MODES);
  it('对上的、AIDC 独有的、ReMAP 独有的，加起来不重不漏', () => {
    expect(rep.matched.length + rep.aidcOnly.length).toBe(FAULT_MODES.length);
    expect(rep.matched.map((x) => x.aidc)).toContain('MEMP-hard'); expect(rep.aidcOnly).toContain('UPS-hard'); expect(rep.aidcOnly).toContain('SFU-hard');
    expect(rep.remapOnly).toEqual(['power-slow', 'other-sdc']);
  });
  it('一条 ReMAP 模式拆给多条 AIDC 模式时，FIT 按原比例分，总和不变', () => {
    const hbm = rep.matched.filter((x) => x.remap === 'hbm-uce'), total = hbm.reduce((s, x) => s + x.fitNew, 0);
    expect(hbm.map((x) => x.aidc).sort()).toEqual(['MEMP-hard', 'MEMT-hard']); expect(total).toBeCloseTo(1058.8, 0);
    expect(hbm.find((x) => x.aidc === 'MEMT-hard')!.fitNew / hbm.find((x) => x.aidc === 'MEMP-hard')!.fitNew).toBeCloseTo(400 / 173.3, 2);
  });
  it('取出 ReMAP 的检查点参数：基线恢复 10 分钟、重算 5 分钟、开销 0.66%；措施给出 5 分钟、1 分钟、0.08%', () => {
    expect(rep.checkpoint.restartSec).toBeCloseTo(600, 6); expect(rep.checkpoint.reworkSec).toBeCloseTo(300, 6); expect(rep.checkpoint.overhead).toBeCloseTo(4 / 604, 6);
    expect(rep.checkpoint.measure).toMatchObject({ id: 'fast-checkpoint' }); expect(rep.checkpoint.measure!.restartSec).toBeCloseTo(300, 6); expect(rep.checkpoint.measure!.reworkSec).toBeCloseTo(60, 6);
  });
  it('应用导入只换 FIT，不改别的，也不改原来的库', () => {
    const lib = applyImport(rep, FAULT_MODES), a = lib.find((m) => m.id === 'OPT-hard')!, b = FAULT_MODES.find((m) => m.id === 'OPT-hard')!;
    expect(a.fit).toBeCloseTo(3775.5, 0); expect(b.fit).toBe(66.7); expect(a.name).toBe(b.name); expect(a.src).toMatch(/^ReMAP/);
    expect(lib.find((m) => m.id === 'UPS-hard')).toBe(FAULT_MODES.find((m) => m.id === 'UPS-hard'));
  });
});

describe('拓扑导出', () => {
  it('1024 卡形态对应 ReMAP 的拓扑字段', () => expect(topologyForRemap(ATLAS950)).toMatchObject({ cardsPerSupernode: 1024, cardsPerRack: 64, cardsPerNode: 8, cardsPerBoard: 8, scaleUpSwitchesPerRack: 4, interconnectRacksPerSupernode: 4, l2DevicesPerSupernode: 16, ioBladesPerRack: 2, planesPerSupernode: 8, opticalLinksPerNode: 16 }));
  it('和 ReMAP 的光模块公式核对：2 × 节点数 × 每节点光链路 = 4096', () => { const t = topologyForRemap(ATLAS950); expect(2 * (t.cardsPerSupernode / t.cardsPerNode) * t.opticalLinksPerNode).toBe(4096); });
  it('互联柜按正文口径时是 2 个；单柜没有互联柜和光链路', () => { expect(topologyForRemap(variant(ATLAS950, { l2PerInterconnectCabinet: 8 })).interconnectRacksPerSupernode).toBe(2); expect(topologyForRemap(variant(ATLAS950, { cabinets: 1 }))).toMatchObject({ interconnectRacksPerSupernode: 0, opticalLinksPerNode: 0 }); });
});

describe('证据包', () => {
  const make = (o = {}) => buildEvidence({ schemeName: '默认方案', flow: { ...defaults(), ...o }, comm: COMM_DEFAULTS, now: new Date('2026-12-04T10:00:00Z') });
  it('默认方案：三个参数的值和工作台里显示的一致', async () => {
    const pkg = await make(), eff = Object.fromEntries(pkg.items[0].measure.effects.map((e) => [e.param, e.value]));
    expect(pkg.version).toBe(EVIDENCE_VERSION); expect(pkg.items[0].measure).toMatchObject({ id: 'aidc-ckpt-tiered', category: 'checkpoint', enabled: false, evidence: 'assumed' });
    expect(eff.overhead).toBeCloseTo(0.195 / 600.195, 4); expect(eff['restart.hours'] * 3600).toBeCloseTo(268, 0); expect(eff['reworkHours'] * 3600).toBeCloseTo(326.5, 0);
    expect(pkg.items[0].basis.bottleneck).toBe('存储后端总带宽'); expect(pkg.items[0].basis.assumed.map((a) => a.name)).toContain('存储后端总带宽');
  });
  it('符合 ReMAP 的定义：参数名、取值范围、文字长度', async () => { expect(validateEvidence(await make())).toEqual([]); expect(validateEvidence(await make({ size: 200, buffer: 'none' }))).toEqual([]); });
  it('不合规的会被指出', async () => { const pkg = await make(); pkg.items[0].measure.effects.push({ param: 'nope', op: 'set', value: 1 }, { param: 'overhead', op: 'set', value: 2 }); expect(validateEvidence(pkg)).toHaveLength(2); });
  it('包里带完整场景，能读回来；复算结果一致', async () => {
    const pkg = await make({ size: 24, replica: 'cab' });
    expect(parseScenario(serializeScenario(pkg.scenario)).jobs[0].checkpoint).toMatchObject({ sizeGB: 24000, replica: 'cabinet', target: 'service' });
    expect(pkg.items[0].basis.scenarioRef).toMatch(/^sha256:[0-9a-f]{64}$/); expect(await recheckEvidence(JSON.parse(JSON.stringify(pkg)))).toBe(true);
  });
  it('改了包里的结果，复算会发现', async () => { const pkg = await make(); pkg.items[0].measure.effects[0].value *= 2; expect(await recheckEvidence(pkg)).toBe(false); });
  it('网络退化的结论作为发现给出，不做成措施', async () => { const pkg = await make(); expect(pkg.items).toHaveLength(1); expect(pkg.findings[0]).toMatchObject({ id: 'net-degrade' }); expect(pkg.findings[0].results.speedOneInterconnectCabinetDown).toBeGreaterThan(0.99); });
});
