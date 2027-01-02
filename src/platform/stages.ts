// 平台的四个环节和它们之间的关系。
// 故事线：分析排出 top 风险 → 设计选机制算收益 → 评测验证机制真能兜住 → 现网运行把实测送回前面三步。
// 第四环叫"现网运行"而不叫"现网反馈 / 回馈"：回馈是环与环之间的关系（后三环都能往回送），不是某一环的名字。
// 每个环节要么由本平台自己实现，要么留出位置给内网的平台以 iframe 接进来（契约见 bridge.ts）。

export type StageId = 'analyze' | 'design' | 'verify' | 'field';

/** 这一环在本平台的完成度：全做了 / 做了一部分、其余等内网 / 完全等内网接入。 */
export type Impl = 'local' | 'partial' | 'embed';

export interface Stage {
  id: StageId;
  no: string;
  name: string;
  en: string;
  /** 一句话：这一环回答什么问题。 */
  question: string;
  /** 更短的一句，首页和导航的悬停提示用。 */
  brief: string;
  /** 进这一环要先有什么。 */
  inputs: string[];
  /** 这一环交出什么。 */
  outputs: string[];
  /** 这一环能往回馈给哪几环（顺序即展示顺序）。 */
  feedback: StageId[];
  impl: Impl;
  /** 本平台做到哪一步、哪些等内网接入。 */
  note: string;
  /** 地址（hash 路由的第一段）。 */
  path: string;
}

export const STAGES: Stage[] = [
  {
    id: 'analyze', no: '01', name: '可靠性分析', en: 'ANALYZE', path: '#/analyze',
    question: '这座 AIDC 现在能做到多少、离目标差多少、先改哪里。', brief: '找出 top 风险和薄弱点',
    inputs: ['公开图纸和规格', '公开故障率和修复时长', 'ReMAP 故障事件库', '现网校正过的取值'],
    outputs: ['分层可用度（计算 / 供电 / 制冷）', '薄弱点排序', 'top 风险清单'],
    feedback: [],
    impl: 'local',
    note: '本平台已有的内容都在这一环：分层模型、薄弱点、事件仿真、3D 数字孪生。',
  },
  {
    id: 'design', no: '02', name: '可靠性设计', en: 'DESIGN', path: '#/design',
    question: '针对 top 风险上哪些机制和措施，算出来够不够目标。', brief: '针对风险定机制，算收益够不够',
    inputs: ['分析给的 top 风险和指标目标', '机制库和措施库'],
    outputs: ['设计方案（机制开关 + 措施集）', '预期收益和离目标的差距'],
    feedback: ['analyze'],
    impl: 'partial',
    note: '本平台做机制选型、收益重算和设计自检；详细设计（选型、参数、图纸）在内网平台，按 iframe 接入。',
  },
  {
    id: 'verify', no: '03', name: '可靠性评测', en: 'VERIFY', path: '#/verify',
    question: '设计的机制在故障下真能兜住吗，兜住用了多久。', brief: '把故障跑一遍，验证机制兜得住',
    inputs: ['设计方案里的机制开关', '现网要求还原的场景'],
    outputs: ['用例通过与否', '实际动作时序', '没兜住的缺口'],
    feedback: ['design', 'analyze'],
    impl: 'partial',
    note: '本平台用事件仿真跑同一条故障的"机制开 / 机制关"两遍作为用例；实物试验台和现场测试在内网平台，按 iframe 接入。',
  },
  {
    id: 'field', no: '04', name: '现网运行', en: 'OPERATE', path: '#/field',
    question: '现网真发生了什么，实测的数和模型里的差多少。', brief: '用现网事件和实测数据校正前三环',
    inputs: ['现网故障事件', '现网实测故障率和修复时长'],
    outputs: ['校正后的取值', '要补的故障模式', '要还原的场景'],
    feedback: ['verify', 'design', 'analyze'],
    impl: 'embed',
    note: '现网数据在内网，本平台只放了示例数据和回馈入口，真数据按 iframe 或数据源接口接入。',
  },
];

export const STAGE = Object.fromEntries(STAGES.map((s) => [s.id, s])) as Record<StageId, Stage>;
export const stageOf = (id: string): Stage | undefined => STAGE[id as StageId];

/** 每条回馈走的是什么事。键是"从>到"。 */
const EDGE_TEXT: Record<string, string> = {
  'design>analyze': '自检发现问题 · 收益不够目标',
  'verify>design': '机制没兜住 · 动作比设计慢',
  'verify>analyze': '暴露模型里没有的失效路径',
  'field>verify': '现网场景要在评测里还原',
  'field>design': '措施没覆盖到 · 措施失效',
  'field>analyze': '实测故障率 · 修复时长 · 新故障模式',
};

/** 回馈关系：from 这一环能回馈给 to 这一环。首页上画的弧线就是这张表。 */
export const FEEDBACK_EDGES: { from: StageId; to: StageId; what: string }[] =
  STAGES.flatMap((s) => s.feedback.map((to) => ({ from: s.id, to, what: EDGE_TEXT[`${s.id}>${to}`] ?? '' })));

/** 前进方向：01 → 02 → 03 → 04 每一步交出去的是什么。 */
export const FORWARD_TEXT: Record<string, string> = {
  'analyze>design': 'top 风险和指标目标',
  'design>verify': '要验证的机制和判据',
  'verify>field': '上线前的结论和遗留缺口',
};
