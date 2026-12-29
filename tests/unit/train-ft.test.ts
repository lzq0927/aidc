// 训练容错：状态机要和上游迁移表一致，故障分级要对得上 faultCode.json，
// 最关键的是——恢复做得对不对，用"恢复后的参数是否和没出故障那一遍按位一致"来判。
import { describe, expect, it } from 'vitest';
import { TRAIN_FAULTS, TFT_TRANS, bestCkptPeriod, effectiveRatio, nextState, pickRecovery, recoverPhases, totalSec, DEFAULT_CTX, TFT_ENV } from '../../src/sim/train/ft.ts';
import { JOB_300B, NPU950, mfu, paramCount, paramsPerRank, ranksOf, schedule } from '../../src/sim/train/ops.ts';
import { TrainJob, baseline } from '../../src/sim/train/job.ts';

const TINY_JOB = { dpRanks: 4, ckptPeriod: 0, seed: 9 };

describe('MindIO TFT Controller 状态机', () => {
  it('迁移表和上游 controller_state_machine.cpp 一致', () => {
    expect(nextState('INIT', 'OK')).toBe('NORMAL');
    expect(nextState('NORMAL', 'ERROR')).toBe('ABNORMAL');
    expect(nextState('ABNORMAL', 'OK')).toBe('ENV_CLEAR');
    expect(nextState('ABNORMAL', 'RERUN')).toBe('NORMAL');      // errorRank 为空时退回正常
    expect(nextState('ENV_CLEAR', 'OK')).toBe('REPAIR');
    expect(nextState('ENV_CLEAR', 'DOWNGRADE')).toBe('DG_REPAIR');
    expect(nextState('REPAIR', 'OK')).toBe('NORMAL');
    expect(nextState('REPAIR', 'ERROR')).toBe('DUMP');
    expect(nextState('DG_REPAIR', 'OK')).toBe('DOWNGRADE');
    expect(nextState('DOWNGRADE', 'NEED_RETRY')).toBe('UPGRADE');
    expect(nextState('UPGRADE', 'OK')).toBe('ENV_CLEAR');
    expect(nextState('NORMAL', 'PAUSE')).toBe('PAUSE');
    expect(nextState('NORMAL', 'SWITCH')).toBe('STEP_FINISH');
    expect(nextState('STEP_FINISH', 'OK')).toBe('MIGRATION');
    expect(nextState('MIGRATION', 'OK')).toBe('NORMAL');
    expect(nextState('DUMP', 'OK')).toBe('EXIT');
    expect(nextState('EXIT', 'OK')).toBe('FINAL');
  });
  it('任何状态收到 STOP_SERVICE 都不会停在原地', () => {
    for (const [s, m] of Object.entries(TFT_TRANS)) if (s !== 'FINAL' && s !== 'DUMP' && s !== 'INIT') expect(m.STOP_SERVICE).toBeTruthy();
  });
  it('心跳默认值和上游一致：2 秒一次，连丢 4 个周期判超时', () => {
    expect(TFT_ENV.heartbeatInterval).toBe(2);
    expect(TFT_ENV.heartbeatTimeout).toBe(TFT_ENV.heartbeatInterval * 4);
    expect(TFT_ENV.arfWait).toBe(600);
  });
});

describe('故障分级与恢复阶梯', () => {
  it('每条故障都有故障码、级别和检测方', () => {
    for (const f of TRAIN_FAULTS) { expect(f.code.length).toBeGreaterThan(0); expect(f.level).toBeTruthy(); expect(f.detectSec).toBeGreaterThan(0); }
  });
  it('HBM 多比特 ECC 走进程级在线恢复，不用重调度', () => {
    const f = TRAIN_FAULTS.find((x) => x.id === 'hbm-uce')!;
    expect(f.code).toBe('80E01801');
    expect(f.level).toBe('RestartBusiness');
    expect(pickRecovery(f, DEFAULT_CTX)).toBe('retry');
  });
  it('默认级别和上游 faultCode.json 一致', () => {
    const lv = (id: string) => TRAIN_FAULTS.find((x) => x.id === id)!.level;
    expect([lv('sram-uce'), lv('hccl-retry-fail'), lv('suspect-remote'), lv('npu-reset'), lv('npu-separate'), lv('subhealth')])
      .toEqual(['RestartNPU', 'NotHandleFault', 'NotHandleFault', 'RestartNPU', 'SeparateNPU', 'SubHealthFault']);
  });
  it('算子级重执行已经失败的通信故障，升到进程级 retry', () => {
    expect(pickRecovery(TRAIN_FAULTS.find((x) => x.id === 'hccl-retry-fail')!, DEFAULT_CTX)).toBe('retry');
  });
  it('进程卡死只能重调度，不能 retry', () => {
    expect(pickRecovery(TRAIN_FAULTS.find((x) => x.id === 'proc-hang')!, DEFAULT_CTX)).toBe('arf');
  });
  it('DP 组里没有完整副本时，retry 和 ARF 都不可用，退到 Job 级', () => {
    const f = TRAIN_FAULTS.find((x) => x.id === 'hbm-uce')!;
    expect(pickRecovery(f, { ...DEFAULT_CTX, replicaOK: false })).toBe('job');
  });
  it('正在存 Checkpoint 时触发，ARF 不支持，退到 Job 级', () => {
    expect(pickRecovery(TRAIN_FAULTS.find((x) => x.id === 'proc-hang')!, { ...DEFAULT_CTX, savingCkpt: true })).toBe('job');
  });
  it('静默错误不能在线修，只能存临终 Checkpoint 后退出', () => {
    expect(pickRecovery(TRAIN_FAULTS.find((x) => x.id === 'sdc')!, DEFAULT_CTX)).toBe('dump-exit');
  });
  it('越往后的恢复级别越慢：op-retry < retry < arf < job', () => {
    const f = TRAIN_FAULTS.find((x) => x.id === 'hccl-retry-fail')!;
    const t = (r: Parameters<typeof recoverPhases>[1]) => totalSec(recoverPhases(f, r, DEFAULT_CTX));
    expect(t('op-retry')).toBeLessThan(t('retry'));
    expect(t('retry')).toBeLessThan(t('arf'));
    expect(t('arf')).toBeLessThan(t('job'));
  });
  it('每个阶段都说得出是谁在做，关键阶段还能指到上游代码', () => {
    const ph = recoverPhases(TRAIN_FAULTS[0], 'retry', DEFAULT_CTX);
    expect(ph.every((x) => x.who.length > 0 && x.sec > 0)).toBe(true);
    expect(ph.filter((x) => x.code).length).toBeGreaterThanOrEqual(5);
  });
});

describe('自适应检查点周期（对应 MindSpore ATO）', () => {
  it('故障越频繁，最优周期越短', () => {
    const a = bestCkptPeriod(30, 12, 2, 10000), b = bestCkptPeriod(30, 12, 20, 10000);
    expect(b).toBeLessThan(a);
  });
  it('在最优周期附近，有效训练占比最高', () => {
    const save = 30, step = 12, faults = 10, steps = 10000;
    const best = bestCkptPeriod(save, step, faults, steps);
    const at = (n: number) => effectiveRatio(step, save, n, faults, steps);
    expect(at(best)).toBeGreaterThan(at(best * 0.25));
    expect(at(best)).toBeGreaterThan(at(best * 4));
  });
});

describe('目标规模的算子表', () => {
  it('300B MoE 的参数量和每卡参数量在合理量级', () => {
    expect(paramCount(JOB_300B) / 1e9).toBeGreaterThan(100);
    expect(paramCount(JOB_300B) / 1e9).toBeLessThan(1000);
    expect(paramsPerRank(JOB_300B)).toBeLessThan(paramCount(JOB_300B));
    expect(ranksOf(JOB_300B)).toBe(1024);
  });
  it('一步的时间由算子逐项加出来，且分得清计算和通信', () => {
    const { ops, stepSec } = schedule(JOB_300B, NPU950);
    expect(ops.length).toBeGreaterThan(12);
    expect(Math.abs(ops.reduce((a, o) => a + o.sec, 0) - stepSec)).toBeLessThan(1e-9);
    expect(ops.some((o) => o.kind === 'comm' && o.api.startsWith('Hccl'))).toBe(true);
    expect(ops.some((o) => o.api === 'FlashAttentionScore')).toBe(true);
    expect(stepSec).toBeGreaterThan(2);
    expect(stepSec).toBeLessThan(300);
  });
  it('算力利用率落在 10%–75% 这个现实区间', () => {
    const v = mfu(JOB_300B, NPU950);
    expect(v).toBeGreaterThan(0.1);
    expect(v).toBeLessThan(0.75);
  });
  it('张量并行度越高，通信时间占比越大', () => {
    const s1 = schedule({ ...JOB_300B, tp: 2, dp: 64 }), s2 = schedule({ ...JOB_300B, tp: 8, dp: 16 });
    const share = (s: typeof s1) => s.ops.filter((o) => o.kind === 'comm').reduce((a, o) => a + o.sec, 0) / s.stepSec;
    expect(share(s2)).toBeGreaterThan(share(s1));
  });
});

describe('故障真的影响业务，恢复真的把业务救回来', () => {
  it('HBM 不可纠正错误会把那个 rank 的参数改坏', () => {
    const job = new TrainJob(TINY_JOB);
    for (let i = 0; i < 3; i++) job.runStep();
    const before = Float64Array.from(job.ranks[1].P);
    job.inject('hbm-uce', 1);
    expect(job.ranks[1].healthy).toBe(false);
    expect(job.ranks[1].corrupted).toBeGreaterThan(0);
    expect(Array.from(job.ranks[1].P)).not.toEqual(Array.from(before));
  });

  it('进程级在线恢复 retry：恢复后参数和没出故障那一遍按位一致', () => {
    const base = baseline(6, TINY_JOB);
    const job = new TrainJob(TINY_JOB);
    for (let i = 0; i < 5; i++) job.runStep();          // 前 5 步照常
    job.inject('hbm-uce', 2);                            // 第 6 步算到一半出 UCE
    expect(job.incident!.recovery).toBe('retry');
    while (job.incident) job.tick(5);                    // 走完停设备 / 清理 / 从副本收参数 / 回滚 / 重跑
    expect(job.step).toBe(6);
    expect(job.ranks[2].healthy).toBe(true);
    expect(job.hash()).toBe(base.hash);                  // 精度一点没丢
    expect(job.lostSec).toBeGreaterThan(20);             // 但确实停了几十秒
  });

  it('进程掉线走 ARF 重调度：恢复后同样按位一致，只是慢很多', () => {
    const base = baseline(6, TINY_JOB);
    const retryJob = new TrainJob(TINY_JOB);
    for (let i = 0; i < 5; i++) retryJob.runStep();
    retryJob.inject('hbm-uce', 1); while (retryJob.incident) retryJob.tick(5);

    const job = new TrainJob(TINY_JOB);
    for (let i = 0; i < 5; i++) job.runStep();
    job.inject('proc-hang', 1);
    expect(job.incident!.recovery).toBe('arf');
    while (job.incident) job.tick(5);
    expect(job.step).toBe(6);
    expect(job.hash()).toBe(base.hash);
    expect(job.lostSec).toBeGreaterThan(retryJob.lostSec);
  });

  it('静默错误：没人报警，参数被改坏后一直错下去', () => {
    const base = baseline(8, TINY_JOB);
    const job = new TrainJob(TINY_JOB);
    for (let i = 0; i < 4; i++) job.runStep();
    job.inject('sdc', 0);
    expect(job.incident!.recovery).toBe('dump-exit');
    while (job.incident) job.tick(10);
    while (job.step < 8) job.runStep();                        // 假设没人发现、继续训到同一步，再比
    expect(job.step).toBe(base.job.step);
    // 比的是没被改过的 rank 1：坏 rank 的梯度经 AllReduce 把它也带偏了
    expect(Array.from(job.ranks[1].P)).not.toEqual(Array.from(base.job.ranks[1].P));
  });

  it('没有副本可用时退到 Job 级，从 Checkpoint 续训，进度回到检查点那一步', () => {
    const job = new TrainJob({ ...TINY_JOB, ckptPeriod: 2, ctx: { ckptPeriodSteps: 2 } });
    for (let i = 0; i < 4; i++) { job.runStep(); if (job.step % 2 === 0) job.saveCkpt(); }
    for (const r of job.ranks.slice(1)) r.healthy = false;     // 只剩一个 rank 的参数可信，而它正是出故障的那个
    job.inject('hbm-uce', 0);
    expect(job.incident!.recovery).toBe('job');
    while (job.incident) job.tick(20);
    expect(job.step).toBe(4);
    expect(job.ranks.every((r) => r.healthy)).toBe(true);
  });

  it('弹性缩容：摘掉一个 DP 域后还能继续训，但结果不再等于原来那一遍', () => {
    const base = baseline(6, TINY_JOB);
    const job = new TrainJob(TINY_JOB);
    for (let i = 0; i < 5; i++) job.runStep();
    const inc = job.inject('npu-separate', 3)!;
    inc.recovery = 'elastic';
    inc.phases = recoverPhases(inc.fault, 'elastic', { ...job.ctx, replicaOK: true });
    while (job.incident) job.tick(5);
    expect(job.active.length).toBe(3);
    expect(job.scaleDown).toBe(1);
    expect(job.step).toBe(base.job.step);
    expect(Array.from(job.ranks[0].P)).not.toEqual(Array.from(base.job.ranks[0].P));   // 比留下来的 rank，步数相同
    const l0 = job.loss; for (let i = 0; i < 20; i++) job.runStep();
    expect(job.loss).toBeLessThan(l0);                         // 缩容后仍在收敛
  });

  it('整段跑下来，有效训练占比会被故障拉低，而且记得下每一次事故', () => {
    const job = new TrainJob({ ...TINY_JOB, ckptPeriod: 50 });
    job.tick(job.stepSec * 10);
    const clean = job.stats().goodput;
    job.inject('proc-hang', 2);
    while (job.incident) job.tick(10);
    job.tick(job.stepSec * 5);
    const s = job.stats();
    expect(s.goodput).toBeLessThan(clean);
    expect(s.incidents).toBe(1);
    expect(job.trace.some((e) => e.kind === 'recovered')).toBe(true);
    expect(job.trace.some((e) => e.code)).toBe(true);
  });

  it('不出故障时，时间推进和直接跑步数是一致的', () => {
    const a = new TrainJob(TINY_JOB); a.tick(a.stepSec * 7 + 1e-9);
    const b = baseline(7, TINY_JOB);
    expect(a.step).toBe(7);
    expect(a.hash()).toBe(b.hash);
  });
});
