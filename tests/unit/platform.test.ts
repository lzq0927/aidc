// 平台层：四个环节的定义和回馈关系、路由、风险清单、接入契约、数据源覆盖层、设计环的收益计算。
import { describe, expect, it, beforeEach } from 'vitest';
import { FEEDBACK_EDGES, FORWARD_TEXT, STAGE, STAGES } from '../../src/platform/stages.ts';
import { parse, href, type Route } from '../../src/platform/route.ts';
import { risks, gaps, headline } from '../../src/platform/risks.ts';
import { PROTOCOL } from '../../src/platform/bridge.ts';
import { BUILTIN, faultModes, mechanisms, originOf, register, summary, unregister } from '../../src/platform/source.ts';
import { FAULT_MODES, MECH, MECHANISMS, MODE } from '../../src/data/library.ts';
import { facilityLoss, facilityMeasures } from '../../src/remap/aidc-scenario.ts';
import { DEFAULT_TARGET_AVAIL, benefit, hoursOfAvail } from '../../src/platform/design.ts';
import { INCIDENTS, RATES } from '../../src/platform/field.ts';
import { presetsOf, worse, type Run } from '../../src/platform/verify.ts';

describe('四个环节', () => {
  it('一共四环，编号和地址对得上', () => {
    expect(STAGES.map((s) => s.id)).toEqual(['analyze', 'design', 'verify', 'field']);
    expect(STAGES.map((s) => s.no)).toEqual(['01', '02', '03', '04']);
    for (const s of STAGES) expect(s.path).toBe(`#/${s.id}`);
  });

  it('回馈只往回走，不往前走：设计→分析，评测→前两环，现网→前三环', () => {
    expect(STAGE.analyze.feedback).toEqual([]);
    expect(STAGE.design.feedback).toEqual(['analyze']);
    expect(new Set(STAGE.verify.feedback)).toEqual(new Set(['analyze', 'design']));
    expect(new Set(STAGE.field.feedback)).toEqual(new Set(['analyze', 'design', 'verify']));
    expect(FEEDBACK_EDGES).toHaveLength(6);
    const order = STAGES.map((s) => s.id);
    for (const e of FEEDBACK_EDGES) expect(order.indexOf(e.to)).toBeLessThan(order.indexOf(e.from));
  });

  it('每条回馈线和每个前进箭头都有一句说明', () => {
    for (const e of FEEDBACK_EDGES) expect(e.what.length).toBeGreaterThan(4);
    expect(Object.keys(FORWARD_TEXT)).toEqual(['analyze>design', 'design>verify', 'verify>field']);
  });
});

describe('路由', () => {
  it('首页、3D、四个环节', () => {
    expect(parse('#/')).toEqual({ view: 'portal' });
    expect(parse('')).toEqual({ view: 'portal' });
    expect(parse('#/twin')).toEqual({ view: 'twin', rest: [] });
    expect(parse('#/twin/pod/1')).toEqual({ view: 'twin', rest: ['pod', '1'] });
    expect(parse('#/analyze/all/weak')).toEqual({ view: 'stage', stage: 'analyze', rest: ['all', 'weak'] });
    expect(parse('#/design')).toEqual({ view: 'stage', stage: 'design', rest: [] });
    expect(parse('#/verify')).toEqual({ view: 'stage', stage: 'verify', rest: [] });
    expect(parse('#/field')).toEqual({ view: 'stage', stage: 'field', rest: [] });
  });

  it('旧地址 #/workbench/… 仍然进可靠性分析', () => {
    expect(parse('#/workbench/power/pfm')).toEqual({ view: 'stage', stage: 'analyze', rest: ['power', 'pfm'] });
    expect(parse('#/workbench')).toEqual({ view: 'stage', stage: 'analyze', rest: [] });
  });

  it('不认识的地址回首页；写出来的地址能再读回去', () => {
    expect(parse('#/nope')).toEqual({ view: 'portal' });
    const rs: Route[] = [{ view: 'portal' }, { view: 'twin', rest: ['pod', '2'] }, { view: 'stage', stage: 'design', rest: [] }];
    for (const r of rs) {
      expect(parse(href(r))).toEqual(r);
    }
  });
});

describe('top 风险清单', () => {
  for (const gen of ['gen1', 'gen2'] as const) {
    it(`${gen}：条数和可用度模型的设施项一致，按年损失降序`, () => {
      const rs = risks(gen), loss = facilityLoss(gen);
      expect(rs).toHaveLength(loss.rows.length);
      for (let i = 1; i < rs.length; i++) expect(rs[i - 1].hours).toBeGreaterThanOrEqual(rs[i].hours);
      expect(rs.reduce((a, r) => a + r.hours, 0)).toBeCloseTo(loss.hoursPerYear, 6);
      expect(rs.reduce((a, r) => a + r.share, 0)).toBeCloseTo(1, 6);
    });

    it(`${gen}：引用到的故障码、机制、措施都真的存在`, () => {
      for (const r of risks(gen)) {
        for (const m of r.modes) expect(MODE[m.id], `故障码 ${m.id}`).toBeTruthy();
        for (const m of r.mechs) expect(MECH[m.id], `机制 ${m.id}`).toBeTruthy();
        const ids = facilityMeasures(gen).map((x) => x.id);
        for (const m of r.measures) expect(ids).toContain(m.id);
        const ps = presetsOf(gen).map((p) => p.id);
        for (const p of r.presets) expect(ps).toContain(p.id);
      }
    });

    it(`${gen}：拿来压机制的那条故障（drive）要么是库里的故障码，要么是这一代的组合场景`, () => {
      const ps = presetsOf(gen).map((p) => `preset:${p.id}`);
      for (const r of risks(gen)) {
        if (!r.drive) { expect(r.modes).toHaveLength(0); continue; }
        if (r.drive.startsWith('preset:')) expect(ps).toContain(r.drive);
        else expect(MODE[r.drive], `${r.id} 的 drive=${r.drive}`).toBeTruthy();
        // drive 和自己那条故障不一样时，要写清楚为什么
        if (r.drive !== r.modes[0]?.id) expect(r.driveNote).toBeTruthy();
      }
    });
  }

  it('当前一代最大的一项是二次侧管路，而且它在事件仿真里还没有对应故障（这是个已知缺口）', () => {
    const top = risks('gen1')[0];
    expect(top.id).toBe('cool-loop');
    expect(top.modes).toHaveLength(0);
    expect(gaps('gen1').map((r) => r.id)).toContain('cool-loop');
  });

  it('下一代覆盖二次侧泄漏，不能借用仅当前一代支持的故障来填补缺口', () => {
    expect(risks('gen2').find((r) => r.id === 'cool-loop')!.modes.map((m) => m.id)).toEqual(['SECLEAK-hard']);
    expect(gaps('gen2').map(r => r.id).sort()).toEqual(['cool-riser', 'mv-feed', 'mv-tie']);
    for (const r of risks('gen2').filter(r => ['mv-feed', 'mv-bus', 'mv-tie', 'gen-bus'].includes(r.id))) {
      expect(r.modes).toHaveLength(0);
      expect(r.drive).toBeNull();
    }
  });

  it('一句话结论和模型对得上', () => {
    const h = headline('gen1'), loss = facilityLoss('gen1');
    expect(h.hours).toBeCloseTo(loss.hoursPerYear, 6);
    expect(h.availability).toBeCloseTo(loss.availability, 9);
    expect(h.topNames).toHaveLength(3);
    expect(h.topShare).toBeGreaterThan(0.5);
  });
});

describe('设计环的收益计算', () => {
  it('一条措施都不上最差，全上最好，默认在中间', () => {
    const d = { gen: 'gen1' as const, measures: facilityMeasures('gen1').filter((m) => m.enabled).map((m) => m.id), targetHours: 2.628, risk: null };
    const b = benefit(d);
    expect(b.baseHours).toBeGreaterThan(b.hours);
    expect(b.hours).toBeGreaterThanOrEqual(b.allHours);
    expect(b.hours).toBeCloseTo(b.defaultHours, 9);
    expect(b.cut).toBeCloseTo(b.baseHours - b.hours, 9);
  });

  it('目标小时数由可用度换算，默认 99.97%', () => {
    expect(hoursOfAvail(DEFAULT_TARGET_AVAIL)).toBeCloseTo(2.628, 3);
    expect(hoursOfAvail(1)).toBe(0);
  });

  it('下一代：加上 CBU 健康监测这一条，设施侧降下来、离目标的差距变小', () => {
    const base = facilityMeasures('gen2').filter((m) => m.enabled).map((m) => m.id);
    const target = hoursOfAvail(DEFAULT_TARGET_AVAIL);
    const before = benefit({ gen: 'gen2', measures: base, targetHours: target, risk: null });
    const after = benefit({ gen: 'gen2', measures: [...base, 'fac-cbu-health'], targetHours: target, risk: null });
    expect(after.hours).toBeLessThan(before.hours);
    expect(after.gap).toBeLessThan(before.gap);
    // 这一条措施正好削掉 CBU 那一项的一半
    const cbu = (b: ReturnType<typeof benefit>) => b.rows.find((r) => r.id === 'sn-cbu')!.hoursPerYear;
    expect(cbu(after)).toBeCloseTo(cbu(before) / 2, 6);
  });
});

describe('评测的严重度比较', () => {
  const R = (o: Partial<Run>): Run => ({ exposure:{peakC:null,maxUnpowered:0,maxThermalOff:0,hotSeconds:0,unpoweredSeconds:0,firstTrip:null}, state: 'contained', steps: [], start: 0, target: '', sns: 0, minSla: 1, lost: 0, degr: 0, protectAt: null, impacted: false, settleSec: 10, mech: {}, ...o });
  it('没走出来的比走出来的严重', () => {
    expect(worse(R({ state: 'ongoing' }), R({ state: 'contained' }))).toBe(true);
    expect(worse(R({ state: 'contained' }), R({ state: 'recovered' }))).toBe(true);
    expect(worse(R({ state: 'recovered' }), R({ state: 'contained' }))).toBe(false);
  });
  it('结论一样时比影响范围，再比损失，最后比处置用了多久', () => {
    expect(worse(R({ sns: 2 }), R({ sns: 1 }))).toBe(true);
    expect(worse(R({ lost: 100 }), R({ lost: 1 }))).toBe(true);
    expect(worse(R({ settleSec: 1000 }), R({ settleSec: 10 }))).toBe(true);
    expect(worse(R({ settleSec: null }), R({ settleSec: 10 }))).toBe(true);
  });
  it('完全一样时不算更差', () => { expect(worse(R({}), R({}))).toBe(false); });
});

describe('数据源的覆盖层', () => {
  beforeEach(() => unregister('test'));
  it('默认只有外网这一层，取值就是库里的', () => {
    expect(summary()).toEqual({ layers: 0, modes: 0, mechs: 0, rates: 0 });
    expect(faultModes()).toHaveLength(FAULT_MODES.length);
    expect(mechanisms()).toHaveLength(MECHANISMS.length);
    expect(originOf('UTIL-hard')).toBe(BUILTIN);
  });

  it('叠一层内网数据：能改故障率、能加故障模式，出处跟着变', () => {
    register({ id: 'test', label: '内网（测试）', origin: 'intranet', note: '测试用', rates: { 'UTIL-hard': { perYear: 0.5, repairHours: 1 } } });
    const m = faultModes().find((x) => x.id === 'UTIL-hard')!;
    expect(m.perYear).toBe(0.5);
    expect(m.repairHours).toBe(1);
    expect(originOf('UTIL-hard').id).toBe('test');
    expect(summary().rates).toBe(1);
    unregister('test');
    expect(faultModes().find((x) => x.id === 'UTIL-hard')!.perYear).toBe(MODE['UTIL-hard'].perYear);
  });

  it('builtin 是底层，不能被替换掉', () => {
    expect(() => register({ ...BUILTIN, origin: 'intranet' })).toThrow();
  });
});

describe('接入契约和现网示例', () => {
  it('协议号写死一个版本', () => { expect(PROTOCOL).toBe('remap-aidc/1'); });
  it('现网示例指到的设施项和故障码都真的存在', () => {
    for (const i of INCIDENTS) {
      if (i.facility) expect(risks(i.gen).map((r) => r.id)).toContain(i.facility);
      if (i.mode) expect(MODE[i.mode], `故障码 ${i.mode}`).toBeTruthy();
    }
    for (const r of RATES) expect(risks(r.gen).map((x) => x.id)).toContain(r.facility);
  });
  it('现网示例每条都写了口径说明，免得被当成实测结论直接用', () => {
    for (const r of RATES) expect(r.note.length).toBeGreaterThan(10);
    for (const i of INCIDENTS) expect(i.handled.length).toBeGreaterThan(2);
  });
});
