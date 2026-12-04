// 内置的超节点形态。数字的来源见每份形态的 sources；出处链接在 model/atlas950.ts 的 SRC。
import type { Source, SupernodeProfile } from '../model/profile.ts';

const SPEC = 'https://www.hiascend.com/hardware/cluster';
const TOPO = 'https://support.huaweicloud.com/resmgmt-modelarts/resmgmt-a5_0003.html';
const INTRO = 'https://support.huaweicloud.com/resmgmt-modelarts/resmgmt-a5_0002.html';
const off = (ref: string, note?: string): Source => ({ kind: 'official', ref, note });

/** Atlas 950 SuperPoD，1024 卡：16 个计算柜 + 4 个灵衢互联柜，8 个超平面。 */
export const ATLAS950: SupernodeProfile = {
  id: 'atlas950-1024',
  name: 'Atlas 950 SuperPoD · 1024 卡',
  cabinets: 16, nodesPerCabinet: 8, npusPerNode: 8, cpusPerNode: 2,
  scaleUp: { bladesPerCabinet: 4, planesPerBlade: 2, picsPerPlane: 4, portsPerPic: 4, portGbps: 800, l2PerPlane: 2, l2PerInterconnectCabinet: 4, l2Rows: 8, l2Cols: 16, npuBandwidthGBs: 840 },
  scaleOut: { ioBladesPerCabinet: 2, nicsPerIoBlade: 8, nodesPerIoBlade: 4, portGbps: 800 },
  service: { portsPerNode: 2, portGbps: 25 },
  node: { ddrSlots: 24, ddrMaxGB: 96, ssds: 4 },
  cabinet: { size: [0.6, 2.25, 1.4], powerKW: 100, liquidRatio: 0.836 },
  sources: {
    cabinets: off(SPEC, '16 个计算柜 + 4 个灵衢互联柜'),
    npusPerNode: off(TOPO, '单台计算柜 64 组 NPU 模组；图 1 每块 NPU 板 8 张'),
    cpusPerNode: off(SPEC, '最多 256 个鲲鹏 950，每柜 16 个'),
    'scaleUp.bladesPerCabinet': off(TOPO, '单个计算柜 4 块灵衢互联刀片，每块 32 个接口'),
    'scaleUp.planesPerBlade': off(TOPO, '每台灵衢互联刀片提供 2 个平面接口'),
    'scaleUp.picsPerPlane': off(TOPO, '每个平面 4 个 PIC 子卡，每个 4 个 UB 端口，一个 PIC 是一组 2+2 光模块保护组'),
    'scaleUp.portGbps': off(TOPO, '图中 128 × 800G'),
    'scaleUp.l2PerPlane': off(TOPO, '每个平面连接两台灵衢互联设备'),
    'scaleUp.l2PerInterconnectCabinet': { kind: 'official', ref: SPEC, note: '官网规格和两张图是 4 柜、每柜 4 台；华为云正文按每柜 8 台算出 2 柜。这里取 4' },
    'scaleUp.l2Rows': off(TOPO, '128 个 UB 端口划分为 4 组 8 行'),
    'scaleUp.npuBandwidthGBs': { kind: 'derived', ref: SPEC, note: '官方每张 NPU 1.68 TB/s 双向，单向取一半' },
    'scaleOut.nicsPerIoBlade': off(TOPO, '每台灵衢 IO 转换刀片 8 个或 16 个 UB 网卡'),
    'scaleOut.nodesPerIoBlade': { kind: 'derived', ref: 'https://support.huaweicloud.com/resmgmt-modelarts/resmgmt-a5_0007.html', note: '故障快恢：1825 单板故障时 4 个节点上报不健康' },
    'scaleOut.portGbps': { kind: 'derived', ref: TOPO, note: '参数面图示 Leaf 为 64 × 800G 下行' },
    service: off(TOPO, '业务面图示每节点 2 × 25GE'),
    'node.ddrSlots': { kind: 'derived', ref: SPEC, note: '整机 3072 个内存插槽 ÷ 128 个节点' },
    'node.ddrMaxGB': off(SPEC, '单根内存容量最大 96 GB'),
    'node.ssds': { kind: 'derived', ref: SPEC, note: '整机 512 块硬盘 ÷ 128 个节点' },
    'cabinet.size': off(SPEC, '计算柜 2250 × 600 × 1400 mm（高 × 宽 × 深）'),
    'cabinet.powerKW': off(SPEC, '100 kW 供电'),
    'cabinet.liquidRatio': off(INTRO, '计算柜散热液冷比 83.6%'),
  },
};

/** 同一份形态换规模和选项。64 / 256 / 512 / 1024 卡对应 1 / 4 / 8 / 16 个计算柜。 */
export function variant(base: SupernodeProfile, o: { cabinets?: number; nics?: 8 | 16; l2PerInterconnectCabinet?: number } = {}): SupernodeProfile {
  const cabinets = o.cabinets ?? base.cabinets;
  const p: SupernodeProfile = structuredClone(base);
  p.cabinets = cabinets;
  if (o.nics) p.scaleOut.nicsPerIoBlade = o.nics;
  if (o.l2PerInterconnectCabinet) p.scaleUp.l2PerInterconnectCabinet = o.l2PerInterconnectCabinet;
  const cards = cabinets * p.nodesPerCabinet * p.npusPerNode;
  p.id = `atlas950-${cards}${o.nics === 16 ? '-nic16' : ''}${o.l2PerInterconnectCabinet && o.l2PerInterconnectCabinet !== base.scaleUp.l2PerInterconnectCabinet ? `-ic${o.l2PerInterconnectCabinet}` : ''}`;
  p.name = `Atlas 950 SuperPoD · ${cards} 卡`;
  if (cabinets !== base.cabinets) p.sources.cabinets = { kind: 'official', ref: TOPO, note: '支持 64 / 256 / 512 / 1024 等规模，按柜扩展；小于 1024 卡的连线表官方未给，按同一公式推算' };
  return p;
}

export const PROFILES: SupernodeProfile[] = [ATLAS950, variant(ATLAS950, { cabinets: 8 }), variant(ATLAS950, { cabinets: 4 }), variant(ATLAS950, { cabinets: 1 })];
export const profileById = (id: string) => PROFILES.find((p) => p.id === id);
