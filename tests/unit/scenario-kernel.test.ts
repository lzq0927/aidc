// T8：场景文件读写往返和校验；内核公共部分（随机数、定时事件、变步长、记录器）
import { describe, expect, it } from 'vitest';
import { defaultScenario, parseScenario, serializeScenario, scenarioHash, SCENARIO_VERSION } from '../../src/model/scenario.ts';
import { makeRng, makeScheduler, makeRecorder, nextStep, relax, valueAt, DEFAULT_STEP } from '../../src/sim/kernel/kernel.ts';

describe('场景文件', () => {
  it('默认场景：16 个 POD、64 个超节点里 8 个热备、56 个任务', () => {
    const s = defaultScenario();
    expect(s.version).toBe(SCENARIO_VERSION); expect(s.jobs).toHaveLength(56); expect(s.site.standbySupernodes).toHaveLength(8);
    expect(s.jobs.filter((j) => j.kind === 'train').every((j) => j.checkpoint?.intervalSec === 600)).toBe(true);
    expect(s.jobs[0]).toMatchObject({ id: 'job1', name: 'LLM 预训练 A', sn: '1-1', kind: 'train' });
  });
  it('写出再读入，内容不变', () => { const s = defaultScenario(); expect(parseScenario(serializeScenario(s))).toEqual(s); });
  it('键的顺序不影响指纹；内容变了指纹就变', async () => {
    const a = defaultScenario(), b = JSON.parse(JSON.stringify(a, Object.keys(a).reverse())) as typeof a;
    const reordered = { ...Object.fromEntries(Object.entries(a).reverse()) } as typeof a;
    expect(await scenarioHash(reordered)).toBe(await scenarioHash(a));
    const c = defaultScenario(); c.seed = 43; expect(await scenarioHash(c)).not.toBe(await scenarioHash(a));
    expect((await scenarioHash(a)).startsWith('sha256:')).toBe(true); void b;
  });
  it('版本不认识：拒绝并说明', () => expect(() => parseScenario({ ...defaultScenario(), version: 'aidc-scenario.v9' })).toThrow(/不认识的场景文件版本/));
  it('字段不合法：指出是哪个字段', () => {
    const s = defaultScenario() as any; s.jobs[0].checkpoint.intervalSec = -1;
    expect(() => parseScenario(s)).toThrow(/jobs\.0\.checkpoint\.intervalSec/);
  });
  it('多出不认识的字段：拒绝', () => expect(() => parseScenario({ ...defaultScenario(), extra: 1 })).toThrow(/场景文件不合法/));
  it('任务标识重复：拒绝', () => { const s = defaultScenario(); s.jobs[1].id = s.jobs[0].id; expect(() => parseScenario(s)).toThrow(/任务标识重复/); });
});

describe('随机数', () => {
  it('同一个种子序列相同，不同种子不同', () => {
    const seq = (seed: number) => { const r = makeRng(seed); return Array.from({ length: 5 }, () => r.next()); };
    expect(seq(42)).toEqual(seq(42)); expect(seq(42)).not.toEqual(seq(43));
  });
  it('子序列互不影响：在一条子序列里多抽，不改变另一条', () => {
    const a = makeRng(7), x1 = a.fork('power'), y1 = a.fork('job');
    const b = makeRng(7), x2 = b.fork('power'), y2 = b.fork('job');
    for (let i = 0; i < 100; i++) x2.next();
    expect(y1.next()).toBe(y2.next()); expect(x1.next()).not.toBe(y1.next());
  });
  it('取值范围', () => { const r = makeRng(1); for (let i = 0; i < 1000; i++) { const v = r.next(); expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); expect(r.int(8)).toBeLessThan(8); } });
});

describe('定时事件', () => {
  it('按时间先后执行；同一时间按登记先后', () => {
    const s = makeScheduler(), log: string[] = [];
    s.at(5, () => log.push('b')); s.at(1, () => log.push('a')); s.at(5, () => log.push('c'));
    expect(s.next()).toBe(1); expect(s.run(0.5)).toBe(0); expect(s.run(5)).toBe(3); expect(log).toEqual(['a', 'b', 'c']); expect(s.next()).toBe(Infinity);
  });
});

describe('变步长', () => {
  it('事件刚发生时取最小步长，之后随时间放大，不超过上限', () => {
    expect(nextStep(0, Infinity)).toBe(DEFAULT_STEP.min); expect(nextStep(100, Infinity)).toBe(0.5); expect(nextStep(1e6, Infinity)).toBe(DEFAULT_STEP.max);
  });
  it('不越过最近的定时事件', () => expect(nextStep(1000, 0.3)).toBe(0.3));
  it('一阶惯性：步长再大也不越过目标', () => { expect(relax(20, 100, 1e9, 10)).toBe(100); expect(relax(20, 100, 10, 10)).toBeCloseTo(100 - 80 / Math.E, 9); });
  it('从事件发生到 4 小时后，步数在几千以内', () => { let t = 0, n = 0; while (t < 14400) { t += nextStep(t, Infinity); n++; } expect(n).toBeLessThan(3000); });
});

describe('记录器', () => {
  it('事件附近点密，平稳以后点稀', () => {
    const r = makeRecorder<{ t: number }>(); r.event({ t: 0 });
    for (let t = 0; t <= 3600; t += 0.01) r.sample('x', t, Math.exp(-t / 5));
    const s = r.series.x; expect(s.t.length).toBeLessThan(6000); expect(s.t[1] - s.t[0]).toBeLessThan(0.02);
    expect(valueAt(s, 5)).toBeCloseTo(Math.exp(-1), 2);
  });
  it('数值不变时不重复记点；强制记点总是记', () => {
    const r = makeRecorder<{ t: number }>(); for (let t = 0; t < 1; t += 0.001) r.sample('c', t, 3);
    expect(r.series.c.t.length).toBeLessThan(150); const n = r.series.c.t.length; r.sample('c', 1.0000001, 3, true); expect(r.series.c.t.length).toBe(n + 1);
  });
  it('插值和端点', () => { const s = { t: [0, 10], v: [0, 100] }; expect(valueAt(s, -1)).toBe(0); expect(valueAt(s, 2.5)).toBe(25); expect(valueAt(s, 99)).toBe(100); });
});
