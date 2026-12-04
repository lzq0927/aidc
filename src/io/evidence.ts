// 证据包：把工作台里一套方案的仿真结果写成 ReMAP 能读的措施（docs/design/07 第 4 节）。
// 每一项的 measure 字段直接符合 ReMAP 的措施定义，读进去就是一条待启用的措施；basis 记下这个数是怎么来的。
import { PARAMS, simulate, simulateLoad, avgRework, profileOf, type Params } from '../sim/flow/ckptflow.ts';
import { commStep, type CommParams } from '../sim/flow/comm.ts';
import { DEFAULT_ASSUMPTIONS, defaultScenario, scenarioHash, type Scenario } from '../model/scenario.ts';
import type { FailedSet } from '../model/profile.ts';
import { REMAP_PARAMS, isRatioParam } from './remap.ts';

export const EVIDENCE_VERSION = 'aidc-evidence.v1';

export interface EvidenceItem {
  measure: {
    id: string; name: string; category: 'checkpoint';
    modeIds: string[];
    effects: { param: string; op: 'set'; value: number }[];
    applicability: number; enabled: boolean; hold: boolean;
    evidence: 'assumed';          // 仿真不是实测，一律记为设计假设
    rationale: string; source: string;
  };
  basis: {
    scenarioRef: string;
    results: Record<string, number>;
    official: string[];
    assumed: { name: string; value: number | string; unit: string }[];
    bottleneck: string;
  };
}
/** 不对应 ReMAP 某个参数、但设计时用得上的结论。 */
export interface Finding { id: string; title: string; text: string; results: Record<string, number>; official: string[]; assumed: { name: string; value: number | string; unit: string }[] }
export interface EvidencePackage { version: typeof EVIDENCE_VERSION; createdAt: string; schemeName: string; scenario: Scenario; flow: Params; comm: CommParams; items: EvidenceItem[]; findings: Finding[] }

const BUF = { none: '不缓冲，直接落盘', node: '本节点 Host 内存缓冲', cab: '本柜内存池', sn: '超节点内存池' }, TGT = { ssd: '本地 SSD', biz: '远端存储走业务面', param: '远端存储走参数面', mem: '内存池里留的一份' };
const W = { host: 'Host 内存写入带宽', buf: '缓冲容量', link: '落盘链路', up: '出柜带宽' } as Record<string, string>, D = { link: '每个节点的落盘链路', backend: '存储后端总带宽' } as Record<string, string>;
const round = (v: number, n = 6) => +v.toPrecision(n);

/** 这套参数里哪些是假设值（官方没给），哪些用到了官方数据。 */
function provenance(p: Params) {
  const used = (id: keyof Params) => PARAMS.find((x) => x.id === id)!;
  const assumed: EvidenceItem['basis']['assumed'] = [];
  const add = (id: keyof Params) => { const d = used(id); if (d.tag === '假设' || d.tag === '推算') assumed.push({ name: d.name, value: p[id] as number, unit: d.unit ?? '' }); };
  add('size'); add('hostBw'); if (p.target === 'ssd' || p.source === 'ssd') add('ssdBw'); if (p.target !== 'ssd' || p.source === 'biz' || p.source === 'param') add('backend');
  if (p.bgRate > 0) add('bgRate'); add('fixed'); if (p.skew) add('skew');
  const official = ['每张 NPU 互联带宽 1.68 TB/s（双向）', '每节点内存上限 24 × 96 GB'];
  if (p.target === 'biz' || p.source === 'biz') official.push('业务面每节点 2 × 25GE');
  if (p.target === 'param' || p.source === 'param') official.push(`参数面每块 IO 转换刀片 ${p.nic} 张 UB 网卡`);
  if (p.buffer === 'sn' || p.replica === 'sn') official.push('每柜出柜 128 × 800G，8 个平面');
  return { assumed, official };
}

/** 由一套方案生成证据包。flow = 检查点保存和加载的参数；comm = 训练通信的参数；failed = 网络失效集合（可选）。 */
export async function buildEvidence(input: { schemeName: string; flow: Params; comm: CommParams; failed?: FailedSet; now?: Date }): Promise<EvidencePackage> {
  const p = { ...input.flow, failed: input.failed }, save = simulate(p), load = simulateLoad(p), re = avgRework(save);
  const prof = profileOf(p), net = commStep(prof, input.comm, input.failed ?? {}), one = commStep(prof, input.comm, { icab: [1] });
  // 场景：默认规模，训练任务的检查点策略按这套参数填
  const scenario = defaultScenario();
  scenario.name = input.schemeName; scenario.profile = prof.id;
  const bufMap = { none: 'none', node: 'node', cab: 'cabinet', sn: 'supernode' } as const, tgtMap = { ssd: 'ssd', biz: 'service', param: 'param' } as const, repMap = { none: 'none', cab: 'cabinet', sn: 'supernode' } as const;
  for (const j of scenario.jobs) if (j.checkpoint) j.checkpoint = { intervalSec: p.interval, sizeGB: p.size * 1000, buffer: bufMap[p.buffer], bufferPerNodeGB: p.bufCap, target: tgtMap[p.target], replica: repMap[p.replica], restoreFixedSec: p.fixed };
  scenario.assumptions = { ...structuredClone(DEFAULT_ASSUMPTIONS), hostMemGBs: { ...DEFAULT_ASSUMPTIONS.hostMemGBs, value: p.hostBw }, ssdGBs: { ...DEFAULT_ASSUMPTIONS.ssdGBs, value: p.ssdBw }, storageBackendGBs: { ...DEFAULT_ASSUMPTIONS.storageBackendGBs, value: p.backend } };
  const ref = await scenarioHash(scenario), { assumed, official } = provenance(p), date = (input.now ?? new Date()).toISOString();

  const ckpt: EvidenceItem = {
    measure: {
      id: 'aidc-ckpt-tiered', name: `检查点保存与加载（${BUF[p.buffer]}）`, category: 'checkpoint', modeIds: [],
      effects: [
        { param: 'overhead', op: 'set', value: round(save.overhead) },
        { param: 'restart.hours', op: 'set', value: round(load.restore / 3600) },
        { param: 'reworkHours', op: 'set', value: round(re.avg / 3600) },
      ],
      applicability: 1, enabled: false, hold: false, evidence: 'assumed',
      rationale: `AIDC 流量仿真：${p.size} TB 检查点、${save.C.npus} 卡、${BUF[p.buffer]}、落盘到${TGT[p.target]}、${p.where === 'other' ? '倒换到热备超节点后' : ''}从${TGT[save.C.loadSource]}加载，每 ${p.interval} 秒保存一次。写入卡在${W[save.writeLimit]}，排空卡在${D[save.drainLimit]}。依赖 ${assumed.length} 个官方未给的数：${assumed.map((a) => `${a.name} ${a.value}${a.unit ? ' ' + a.unit : ''}`).join('、')}。`.slice(0, 600),
      source: `AIDC 流量仿真 · ${input.schemeName} · ${date.slice(0, 10)}`.slice(0, 120),
    },
    basis: { scenarioRef: ref, results: { saveBlockSec: round(save.tBlock), durableSec: round(save.tDurable), loadSec: round(load.tBlock), restoreSec: round(load.restore), avgReworkSec: round(re.avg), notDurableWindowSec: round(re.win), bufferPeakGB: round(save.peak), backPressure: save.backP ? 1 : 0 }, official, assumed, bottleneck: D[save.drainLimit] },
  };
  // 网络退化对训练速度的影响：只作为发现给出，不做成措施。ReMAP 的 impact 是整条恢复链的系数，含义不同，不能直接套
  const finding: Finding = {
    id: 'net-degrade', title: '互联柜离线时的训练速度',
    text: `训练通信模型：一个 step 交换 ${input.comm.volumeGB} GB、计算 ${input.comm.computeSec} 秒时，通信占 step 的 ${(net.commFraction * 100).toFixed(2)}%；一个互联柜离线（出柜带宽 75%）训练速度是原来的 ${(one.speed * 100).toFixed(2)}%。`,
    results: { stepSec: round(net.stepSec), commFraction: round(net.commFraction), crossFraction: round(net.crossFraction), speedNow: round(net.speed), speedOneInterconnectCabinetDown: round(one.speed) },
    official: ['一次迭代的总通信数据量达到数百 GB（华为云文档）', '每柜出柜 128 × 800G'],
    assumed: [{ name: '每个 step 的计算时间', value: input.comm.computeSec, unit: '秒' }, { name: '每个 step 的通信量', value: input.comm.volumeGB, unit: 'GB' }],
  };
  return { version: EVIDENCE_VERSION, createdAt: date, schemeName: input.schemeName, scenario, flow: input.flow, comm: input.comm, items: [ckpt], findings: [finding] };
}

/** 按 ReMAP 的定义检查证据包：参数名在清单里，数值在允许范围内。返回问题列表，空表示通过。 */
export function validateEvidence(pkg: EvidencePackage): string[] {
  const bad: string[] = [];
  if (pkg.version !== EVIDENCE_VERSION) bad.push(`版本不对：${pkg.version}`);
  for (const it of pkg.items) {
    const m = it.measure;
    if (!/^[A-Za-z0-9_.-]+$/.test(m.id) || m.id.length > 64) bad.push(`${m.id}：标识不合规`);
    if (m.name.length > 80) bad.push(`${m.id}：名称超过 80 字`);
    if (m.rationale.length > 600) bad.push(`${m.id}：依据超过 600 字`);
    if (m.source.length > 120) bad.push(`${m.id}：出处超过 120 字`);
    if (!m.effects.length || m.effects.length > 6) bad.push(`${m.id}：效果条数应在 1 到 6 之间`);
    for (const e of m.effects) {
      if (!REMAP_PARAMS.includes(e.param)) bad.push(`${m.id}：ReMAP 没有参数 ${e.param}`);
      if (!Number.isFinite(e.value) || e.value < 0) bad.push(`${m.id}：${e.param} 的值不合法`);
      else if (isRatioParam(e.param) ? e.value > 1 : e.value > 8760) bad.push(`${m.id}：${e.param} = ${e.value} 超出范围`);
    }
  }
  return bad;
}

/** 复算：用包里带的参数重新跑一遍，结果必须和包里记的一致。 */
export async function recheckEvidence(pkg: EvidencePackage): Promise<boolean> {
  const again = await buildEvidence({ schemeName: pkg.schemeName, flow: pkg.flow, comm: pkg.comm, failed: pkg.flow.failed, now: new Date(pkg.createdAt) });
  return JSON.stringify(again.items) === JSON.stringify(pkg.items) && JSON.stringify(again.findings) === JSON.stringify(pkg.findings);
}
