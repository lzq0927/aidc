// 训练容错：MindIO TFT 的 Controller 状态机、MindCluster 的故障分级与恢复阶梯。
// 状态机的迁移表、消息名、默认超时都照抄上游（mind-cluster/component/mindio/tft 与 docs/zh/scheduling），
// 出处逐条写在注释里。耗时里"检测、停训、建链、加载"这些量级取自上游文档给的实测参考值，不是本系统实测。

// ---------- Controller 状态机 ----------
// 来源：component/mindio/tft/src/csrc/framework/controller/controller_state_machine.cpp 的迁移表
export const TFT_STATES = ['INIT', 'NORMAL', 'PAUSE', 'STEP_FINISH', 'MIGRATION', 'ABNORMAL', 'ENV_CLEAR', 'REPAIR', 'DG_REPAIR', 'DOWNGRADE', 'UPGRADE', 'DUMP', 'EXIT', 'FINAL'] as const;
export type TftState = typeof TFT_STATES[number];
// 来源：common/common_constants.h 的 TResult
export type TftResult = 'OK' | 'ERROR' | 'PAUSE' | 'SWITCH' | 'RERUN' | 'DOWNGRADE' | 'NEED_RETRY' | 'STOP_SERVICE';

export const TFT_TRANS: Record<TftState, Partial<Record<TftResult, TftState>>> = {
  INIT: { OK: 'NORMAL', ERROR: 'FINAL' },
  NORMAL: { OK: 'NORMAL', ERROR: 'ABNORMAL', PAUSE: 'PAUSE', SWITCH: 'STEP_FINISH', STOP_SERVICE: 'FINAL' },
  PAUSE: { OK: 'NORMAL', ERROR: 'ABNORMAL', STOP_SERVICE: 'EXIT' },
  STEP_FINISH: { OK: 'MIGRATION', STOP_SERVICE: 'EXIT' },
  MIGRATION: { OK: 'NORMAL', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  ABNORMAL: { OK: 'ENV_CLEAR', RERUN: 'NORMAL', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  ENV_CLEAR: { OK: 'REPAIR', DOWNGRADE: 'DG_REPAIR', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  REPAIR: { OK: 'NORMAL', DOWNGRADE: 'DG_REPAIR', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  DG_REPAIR: { OK: 'DOWNGRADE', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  DOWNGRADE: { OK: 'DOWNGRADE', NEED_RETRY: 'UPGRADE', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  UPGRADE: { OK: 'ENV_CLEAR', ERROR: 'DUMP', STOP_SERVICE: 'EXIT' },
  DUMP: { OK: 'EXIT', ERROR: 'EXIT' },
  EXIT: { OK: 'FINAL', ERROR: 'FINAL', STOP_SERVICE: 'FINAL' },
  FINAL: {},
};
export const nextState = (s: TftState, r: TftResult): TftState => TFT_TRANS[s][r] ?? s;

export const STATE_CN: Record<TftState, string> = {
  INIT: '初始化', NORMAL: '正常训练', PAUSE: '暂停', STEP_FINISH: '等待 step 结束', MIGRATION: '迁移', ABNORMAL: '异常处理',
  ENV_CLEAR: '停设备 / 清环境', REPAIR: '修复', DG_REPAIR: '降级前修复', DOWNGRADE: '降级运行', UPGRADE: '升级回原规模',
  DUMP: '临终 Checkpoint', EXIT: '退出', FINAL: '结束',
};

/** 上游默认超时（component/mindio/tft/doc/环境变量.md 与 controller.cpp）。单位：秒 */
export const TFT_ENV = {
  heartbeatInterval: 2,      // TTP_HEARTBEAT_INTERVAL_SEC
  heartbeatTimeout: 8,       // TTP_HEARTBEAT_TIMEOUT_SEC，= 4 个周期
  waitMindX: 30,             // MINDIO_WAIT_MINDX_TIME，Controller 等 ClusterD 响应
  actionLimit: 180,          // TTP_NORMAL_ACTION_TIME_LIMIT，rebuild / repair / rollback 回调超时
  arfWait: 600,              // ARF_WAIT_ADD_TIME = 10 分钟，等新进程注册
  prelockRetry: 3,           // PRELOCK_RETRY_TIME
  sleep: 2,                  // TTP_SLEEP_TIME，发现异常后复核一次
};

// ---------- 故障分级 ----------
// 来源：ascend-device-plugin/build/faultCode.json、faultCustomization.json、SwitchFaultCode.json
// 以及 docs/zh/scheduling/04_usage/04_fault_detection_and_diagnosis/03_configuration/01_fault_classification.md
export type FaultLevel = 'NotHandleFault' | 'RestartRequest' | 'RestartBusiness' | 'FreeRestartNPU' | 'RestartNPU'
  | 'SeparateNPU' | 'PreSeparateNPU' | 'SubHealthFault' | 'SeparateFault' | 'PreSeparateFault' | 'ManuallySeparateNPU' | 'SilentFault';

export const LEVEL_CN: Record<FaultLevel, string> = {
  NotHandleFault: '无需处理', RestartRequest: '重新执行业务请求', RestartBusiness: '重新执行业务', FreeRestartNPU: '空闲时复位芯片',
  RestartNPU: '立即复位芯片', SeparateNPU: '隔离芯片', PreSeparateNPU: '预隔离（不再调度新任务）', SubHealthFault: '亚健康，按策略处理',
  SeparateFault: '隔离节点并重调度', PreSeparateFault: '预隔离节点', ManuallySeparateNPU: '人工隔离（频次超限）', SilentFault: '静默故障，记入故障列表',
};

/** 恢复阶梯，从细到粗。来源：docs/zh/scheduling/04_usage/05_fault_recovery/01_resumable_training */
export type Recovery = 'op-retry' | 'retry' | 'arf' | 'elastic' | 'hotswitch' | 'pod' | 'job' | 'dump-exit';
export const RECOVERY_CN: Record<Recovery, string> = {
  'op-retry': '算子级在线恢复（HCCL 算子重执行 / 借轨 / BGP 切路）',
  retry: '进程级在线恢复 retry（Step 级重计算，通信域不拆）',
  arf: '进程级重调度 recover（ARF：只重起故障节点的进程，其余暂停，重建通信域）',
  elastic: 'DP 弹性缩容（摘掉整个 DP 域继续训，后续再扩回来）',
  hotswitch: '亚健康热切（先拉起备份 Pod，再删掉亚健康 Pod，然后迁移）',
  pod: 'Pod 级重调度（整个 Pod 重建）',
  job: 'Job 级重启（全量进程重拉，从 Checkpoint 续训）',
  'dump-exit': '保存临终 Checkpoint 后退出（不可在线恢复）',
};

export interface FaultKind {
  id: string;
  name: string;
  where: 'npu' | 'node' | 'link' | 'switch' | 'proc' | 'storage';
  code: string;             // device-plugin 故障码
  level: FaultLevel;
  cann?: string;            // CANN 返回的错误码
  raise?: string;           // 框架抛出的异常文本
  detect: string;           // 谁、多久发现
  detectSec: number;
  ladder: Recovery[];       // 优先走前面的，不行再退到后面
  note: string;
}

/** 故障模式库（训练侧）。每条的故障码和级别都能在 faultCode.json 里查到。 */
export const TRAIN_FAULTS: FaultKind[] = [
  {
    id: 'hbm-uce', name: 'HBM 多比特 ECC（不可纠正）', where: 'npu', code: '80E01801', level: 'RestartBusiness',
    cann: '507054', raise: 'HBM MULTI BIT ECC ERROR', detect: '算子执行后 aclrtPeekAtlastError 取到错误码', detectSec: 1.5,
    ladder: ['retry', 'arf', 'job'],
    note: '框架抓到后调 AclrtGetMemUceInfo 记录故障地址，清理阶段 AclrtMemUceRepair 修复，再从健康副本 rank 把参数收回来。同一天内出现 2 次会被判为 ManuallySeparateNPU。',
  },
  {
    id: 'sram-uce', name: '片上缓存不可纠正错误', where: 'npu', code: '80E18008', level: 'RestartNPU',
    cann: '507053', raise: 'UCE ERROR', detect: '算子执行后取错误码', detectSec: 1.5,
    ladder: ['retry', 'arf', 'job'],
    note: 'clean 阶段 check_uce_in_memory 返回 2（低级）或 3（高级）；高级要重建模型和优化器。',
  },
  {
    id: 'hccl-retry-fail', name: 'HCCL 算子重执行失败', where: 'link', code: '8C1F860B', level: 'NotHandleFault',
    cann: '507904', raise: 'HCCL OP RETRY FAILED', detect: '集合通信算子超时后重执行仍失败', detectSec: 6,
    ladder: ['retry', 'arf'],
    note: 'ClusterD 在恢复策略含 retry 时会拦截这个码，先等网络路由收敛再下发策略。',
  },
  {
    id: 'suspect-remote', name: '疑似对端异常', where: 'link', code: '81078603', level: 'NotHandleFault',
    cann: '507057', raise: 'SUSPECT REMOTE ERROR', detect: '本端等不到对端数据', detectSec: 6,
    ladder: ['retry', 'arf'],
    note: '参数面网络故障默认 NotHandle；持续 20 秒升级为 PreSeparateNPU，恢复判定 60 秒。',
  },
  {
    id: 'linkdown', name: '参数面链路 LinkDown', where: 'switch', code: '[0x08520003,na,L2,na]', level: 'NotHandleFault',
    detect: 'device-plugin 巡检上报', detectSec: 3,
    ladder: ['op-retry', 'retry'],
    note: 'HCCS LinkDown 走 BGP 切路，RoCE LinkDown 走借轨；借轨期间 ClusterD 通过 gRPC SwitchNicTrack 控制暂停与回切。',
  },
  {
    id: 'proc-hang', name: '训练进程卡死 / 静默退出', where: 'proc', code: '—', level: 'NotHandleFault',
    detect: 'Controller 心跳：间隔 2 秒，连丢 4 个周期（8 秒）判超时', detectSec: TFT_ENV.heartbeatTimeout,
    ladder: ['arf', 'pod', 'job'],
    note: 'statusMap 里 run_status / data_aval 异常会被判成节点级问题，ConfirmRepairType 直接选 ARF，不走 retry。',
  },
  {
    id: 'npu-reset', name: '芯片故障需立即复位', where: 'npu', code: '80E18005', level: 'RestartNPU',
    detect: 'device-plugin 读故障事件', detectSec: 3,
    ladder: ['arf', 'pod', 'job'],
    note: '一天内出现 3 次升级为 ManuallySeparateNPU。',
  },
  {
    id: 'npu-separate', name: '芯片不可恢复，需隔离', where: 'npu', code: '80818C00', level: 'SeparateNPU',
    detect: 'device-plugin 读故障事件', detectSec: 3,
    ladder: ['arf', 'elastic', 'pod'],
    note: '卡被隔离后不再参与调度；没有备用节点时只能按 DP 域缩容继续。',
  },
  {
    id: 'node-down', name: '节点故障（掉电 / 宕机）', where: 'node', code: '—', level: 'SeparateFault',
    detect: 'NodeD 上报 nodeinfo，ClusterD 汇总', detectSec: 10,
    ladder: ['arf', 'pod', 'job'],
    note: 'Volcano 删掉 ERROR Pod，Ascend Operator 按最小副本要求补新 Pod；新进程注册后 Controller 重建 HCCL 通信域。',
  },
  {
    id: 'subhealth', name: '芯片亚健康（降速但没坏）', where: 'npu', code: '81A3880C', level: 'SubHealthFault',
    detect: 'device-plugin 亚健康巡检', detectSec: 30,
    ladder: ['hotswitch', 'arf'],
    note: '按任务 YAML 的 subHealthyStrategy 处理：ignore / graceExit / forceExit / hotSwitch。热切要先拉起备份 Pod，15 分钟内没完成就退到 Job 级。',
  },
  {
    id: 'pre-separate', name: '预隔离（暂不影响业务）', where: 'npu', code: '81078603', level: 'PreSeparateNPU',
    detect: '故障持续 20 秒（FaultTimeout）', detectSec: 20,
    ladder: [],
    note: '不中断当前任务，后续不再往这张卡上调度；恢复判定 60 秒（RecoverTimeout）。',
  },
  {
    id: 'sdc', name: '计算结果静默错误（SDC）', where: 'npu', code: '—', level: 'NotHandleFault',
    detect: '没有硬件告警，只能靠结果校验或 loss 异常发现', detectSec: 120,
    ladder: ['dump-exit'],
    note: 'Controller 里对应 PRECISION_ERROR，会置 unableRepair：既不能在线修，也不保证临终 Checkpoint 可用，只能回退到更早的检查点。',
  },
  {
    id: 'ckpt-conflict', name: '保存 Checkpoint 期间发生故障', where: 'proc', code: '—', level: 'NotHandleFault',
    detect: '与上面任一故障叠加', detectSec: 5,
    ladder: ['job'],
    note: '上游明确写了"ARF 不支持在保存 Checkpoint 期间触发"；此时只能 Job 级重启，从上一个完整检查点续训。',
  },
];

// ---------- 恢复耗时模型 ----------
// 结构来自 docs/zh/scheduling/.../断点续训 的 T0..T4 拆解；
// 参考值来自同一份文档给出的实测样例（PyTorch GPT-3，单节点 8 卡，NFS 写 2.7 GB/s 读 4.8 GB/s）。
export interface RecoverCtx {
  stepSec: number;          // 一个 step 的时长
  ckptPeriodSteps: number;  // 多少步存一次
  ckptSaveSec: number;      // 存一次要多久
  ckptLoadSec: number;      // 读一次要多久
  initSec: number;          // 图编译 + 初始化
  commInitSec: number;      // 集合通信建链
  podStartSec: number;      // Pod 重建（镜像拉起、进程启动）
  replicaOK: boolean;       // DP 域里还有没有参数完整的副本
  savingCkpt: boolean;      // 故障时是否正在保存 Checkpoint
}

export const DEFAULT_CTX: RecoverCtx = {
  stepSec: 12, ckptPeriodSteps: 100, ckptSaveSec: 30, ckptLoadSec: 20,
  initSec: 70, commInitSec: 25, podStartSec: 90, replicaOK: true, savingCkpt: false,
};

export interface Phase { name: string; sec: number; who: string; api?: string; code?: string; state?: TftState }

/** 在当前上下文下，这种故障实际会走哪一级恢复。对应 Controller::ConfirmRepairType 的判定。 */
export function pickRecovery(f: FaultKind, ctx: RecoverCtx): Recovery {
  if (!f.ladder.length) return 'op-retry';
  if (ctx.savingCkpt && f.ladder.includes('arf')) return 'job';         // ARF 不支持在保存 Checkpoint 期间触发
  for (const r of f.ladder) {
    if ((r === 'retry' || r === 'arf') && !ctx.replicaOK) continue;     // CheckCanRepair：DP 组里找不到完整数据就不能修
    return r;
  }
  return 'job';
}

/** 恢复过程的阶段分解。每一段都对应上游的一次调用，界面按这个画时间线。 */
export function recoverPhases(f: FaultKind, r: Recovery, ctx: RecoverCtx): Phase[] {
  const p: Phase[] = [{ name: '故障发生到被发现', sec: f.detectSec, who: f.detect, api: f.cann ? `aclrtPeekAtlastError → ${f.cann}` : undefined, code: 'mindspore/train/model.py:_handle_exception_info', state: 'NORMAL' }];
  if (r === 'op-retry') {
    p.push({ name: 'HCCL 算子重执行', sec: 4, who: 'CANN / HCCL', api: 'HcclAllReduce retry', state: 'NORMAL' });
    p.push({ name: '本 step 继续', sec: ctx.stepSec * 0.3, who: '框架', state: 'NORMAL' });
    return p;
  }
  p.push({ name: '上报异常、锁定 step', sec: 1, who: 'Processor → Controller', api: 'tft_report_error → HeartBeatMsg → OP_PRELOCK', code: 'controller.cpp:Controller::AbnormalCallback → DoPause → Prelock', state: 'ABNORMAL' });
  p.push({ name: '等 ClusterD 下发停训', sec: Math.min(TFT_ENV.waitMindX, 8), who: 'Controller ↔ TaskD ↔ ClusterD', api: 'report_process_fault → stop train', code: 'controller.cpp:Controller::MindXInnerInteraction', state: 'ABNORMAL' });
  if (r === 'dump-exit') {
    p.push({ name: '保存临终 Checkpoint', sec: ctx.ckptSaveSec, who: '各 rank', api: '_save_checkpoint_on_failure → Rename', code: '_train_fault_tolerance.py:_save_checkpoint_on_failure', state: 'DUMP' });
    p.push({ name: '退出', sec: 2, who: 'Controller', api: 'ExitNotify', state: 'EXIT' });
    return p;
  }
  p.push({ name: '上报候选策略、等策略下发', sec: 4, who: 'Controller → ClusterD', api: `report_recover_strategy → changeStrategy:${r === 'retry' ? 'retry' : r === 'elastic' ? 'downgrade' : r === 'hotswitch' ? 'migration' : 'recover'}`, code: 'controller.cpp:MindXConfirmStrategy → HandleRecoverStrategy', state: 'ABNORMAL' });
  if (r === 'hotswitch') {
    p.push({ name: '拉起备份 Pod 并调度', sec: ctx.podStartSec, who: 'Ascend Operator + Volcano', api: '创建备份 pod', state: 'STEP_FINISH' });
    p.push({ name: '删除亚健康 Pod', sec: 15, who: 'ClusterD → Volcano', state: 'STEP_FINISH' });
  }
  p.push({ name: '停设备', sec: 3, who: 'Processor → 框架 → CANN', api: 'OP_DEVICE_STOP → stop_device → AclRtDeviceTaskAbort', code: '_train_fault_tolerance.py:_tft_stop_callback', state: 'ENV_CLEAR' });
  if (r === 'retry') {
    p.push({ name: '清环境、修复故障地址、沿用原通信域', sec: 8, who: '框架 → CANN', api: 'OP_DEVICE_CLEAN → check_uce_in_memory → Hcclresumecomm → AclrtMemUceRepair', code: '_train_fault_tolerance.py:_tft_clean_callback', state: 'ENV_CLEAR' });
  } else {
    p.push({ name: '清环境、重启设备', sec: 6, who: '框架 → CANN', api: 'OP_DEVICE_CLEAN → restart_device', code: '_train_fault_tolerance.py:_tft_clean_callback', state: 'ENV_CLEAR' });
  }
  if (r === 'arf' || r === 'pod' || r === 'hotswitch') {
    if (r === 'pod') p.push({ name: '删除故障 Pod、重建新 Pod', sec: ctx.podStartSec, who: 'Volcano + Ascend Operator', state: 'REPAIR' });
    else if (r === 'arf') p.push({ name: '等故障节点的新进程注册', sec: Math.min(ctx.podStartSec * 0.5, TFT_ENV.arfWait), who: 'TaskD Agent → Processor', api: 'ARFWait（上限 10 分钟）', code: 'controller.cpp:Controller::ARFWait', state: 'REPAIR' });
    p.push({ name: '重建 HCCL 通信域', sec: ctx.commInitSec, who: '框架 → CANN', api: 'OP_PT_COMM → reinit_process_group → HcclCommDestroy / HcclCommInitRootInfo', code: '_train_fault_tolerance.py:_tft_rebuild_groups', state: 'REPAIR' });
  }
  if (r === 'elastic') {
    p.push({ name: '摘掉整个 DP 域、重建通信域', sec: ctx.commInitSec, who: 'Controller + 框架', api: 'DOWNGRADE_REBUILD → reinit_process_group', code: 'controller.cpp:Controller::DowngradeRunning', state: 'DOWNGRADE' });
  }
  if (ctx.replicaOK && r !== 'job') {
    p.push({ name: '从健康副本 rank 收参数和优化器状态', sec: 6, who: 'Controller 选副本，参数面传输', api: 'OP_REPAIR → RepairSelectReplica → send_recv', code: 'replica_manager.cpp:RepairSelectReplica / _tft_repair_callback', state: 'REPAIR' });
  } else {
    p.push({ name: '从存储加载 Checkpoint', sec: ctx.ckptLoadSec, who: '各 rank', api: 'RT_LOAD_CKPT', code: '_train_fault_tolerance.py:ckpt_load_fn', state: 'REPAIR' });
  }
  if (r === 'job') {
    p.push({ name: '全量进程重拉、图编译与初始化', sec: ctx.initSec, who: 'TaskD + 框架', state: 'INIT' });
  }
  p.push({ name: '回滚到上一步末尾、数据集位置回退', sec: 2, who: 'Processor → 框架', api: 'OP_ROLLBACK → rollback_callback', code: 'model.py:_handle_tft（重置数据集位置与 accu_grads）', state: 'REPAIR' });
  p.push({ name: '恢复训练', sec: 1, who: 'Controller', api: 'OP_NOTIFY_NORMAL → report_recover_status', code: 'controller.cpp:Controller::RepairCallback → NotifyRankRollback', state: 'NORMAL' });
  // T0：要重跑的那部分已经做过的计算
  const redo = r === 'job' ? (ctx.ckptPeriodSteps / 2) * ctx.stepSec : ctx.stepSec;
  p.push({ name: r === 'job' ? '重跑丢掉的进度（平均半个检查点周期）' : '重跑当前 step', sec: redo, who: '训练',
    api: r === 'job' ? 'train_network（从 Checkpoint 的 step 重新跑起）' : 'train_network（同一份数据重跑这一步）',
    code: 'model.py:_train_dataset_sink_process', state: 'NORMAL' });
  return p;
}

export const totalSec = (p: Phase[]) => p.reduce((a, x) => a + x.sec, 0);

/**
 * 自适应检查点周期。来源：MindSpore AdaptTrainOptimizer（_train_fault_tolerance.py）
 * 最优周期 = sqrt(2 · C / (λ · t_step)) 步，λ = 故障次数 / 总步数，C = 存一次的开销。
 */
export function bestCkptPeriod(ckptSaveSec: number, stepSec: number, faults: number, steps: number): number {
  const lambda = faults / Math.max(1, steps);
  if (lambda <= 0) return Infinity;
  return Math.sqrt((2 * ckptSaveSec) / (lambda * stepSec));
}

/** 有效训练占比：正常算的时间 ÷（正常算 + 存检查点 + 故障重跑）。同样出自 ATO 的公式。 */
export function effectiveRatio(stepSec: number, ckptSaveSec: number, periodSteps: number, faults: number, steps: number): number {
  const lambda = faults / Math.max(1, steps);
  return stepSec / (stepSec + ckptSaveSec / periodSteps + 0.5 * lambda * periodSteps * stepSec);
}
