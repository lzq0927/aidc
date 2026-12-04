// 超节点形态：一种超节点的组成和组网方式。3D、2D、仿真都从形态生成，不在各处写死数量。
// Atlas 950 的 1024 卡形态是内置的第一份（data/profiles.ts）；64 / 256 / 512 卡、互联柜 2 柜或 4 柜、8 或 16 张网卡是同一份形态的参数变化。
// 这里只有类型和纯函数：派生数量、端口连线规则、通信路径、失效后的健康度和带宽。

export type SourceKind = 'official' | 'derived' | 'assumed' | 'remap';
/** 一个数的来源：官方资料 / 由官方数字推算 / 本模型的假设 / 取自 ReMAP。 */
export interface Source { kind: SourceKind; ref?: string; note?: string }

export interface SupernodeProfile {
  id: string;
  name: string;
  cabinets: number;              // 计算柜数
  nodesPerCabinet: number;       // 每柜计算节点（1 块 NPU 刀片 + 1 块 CPU 刀片）
  npusPerNode: number;
  cpusPerNode: number;
  scaleUp: {                     // 超平面（灵衢 UB）
    bladesPerCabinet: number;    // 每柜互联刀片（L1）
    planesPerBlade: number;      // 每块互联刀片提供几个平面的接口
    picsPerPlane: number;        // 每个平面几个 PIC 子卡
    portsPerPic: number;         // 每个 PIC 几个口；一个 PIC 是一个 2+2 保护组
    portGbps: number;            // 出柜光口速率
    l2PerPlane: number;          // 每个平面几台互联设备
    l2PerInterconnectCabinet: number;
    l2Rows: number; l2Cols: number;   // 互联设备面板：行 × 列
    npuBandwidthGBs: number;     // 每张 NPU 单向互联带宽
  };
  scaleOut: { ioBladesPerCabinet: number; nicsPerIoBlade: number; nodesPerIoBlade: number; portGbps: number };   // 参数面
  service: { portsPerNode: number; portGbps: number };   // 业务面 / 存储面
  node: { ddrSlots: number; ddrMaxGB: number; ssds: number };
  cabinet: { size: [number, number, number]; powerKW: number; liquidRatio: number };   // 宽 × 高 × 深（米）
  sources: Record<string, Source>;   // 每个字段的来源，键是字段路径
}

/** 由形态算出来的数量，不存，只算。 */
export interface Derived {
  npusPerCabinet: number; npus: number; cpus: number; nodes: number;
  planes: number; bladePorts: number; cabinetUplinks: number; l2Ports: number;
  logicalL2: number;             // 平面 × 每平面设备数：逻辑上的互联设备位置
  l2Devices: number;             // 实际的互联设备台数 = 出柜光口总数 ÷ 每台端口数
  l2Share: number;               // 一台设备承担几个逻辑位置（1024 卡时是 1）
  interconnectCabinets: number;
  links: number; optics: number; groups: number;
  paramPortsPerCabinet: number;
}

export function derive(p: SupernodeProfile): Derived {
  const u = p.scaleUp, npusPerCabinet = p.nodesPerCabinet * p.npusPerNode, planes = u.bladesPerCabinet * u.planesPerBlade;
  const bladePorts = u.planesPerBlade * u.picsPerPlane * u.portsPerPic, cabinetUplinks = u.bladesPerCabinet * bladePorts, l2Ports = u.l2Rows * u.l2Cols;
  const multi = p.cabinets > 1;   // 单柜可以独立成超节点，不需要互联柜
  const logicalL2 = planes * u.l2PerPlane, l2Devices = multi ? (p.cabinets * cabinetUplinks) / l2Ports : 0, links = multi ? p.cabinets * cabinetUplinks : 0;
  return {
    npusPerCabinet, npus: p.cabinets * npusPerCabinet, cpus: p.cabinets * p.nodesPerCabinet * p.cpusPerNode, nodes: p.cabinets * p.nodesPerCabinet,
    planes, bladePorts, cabinetUplinks, l2Ports, logicalL2, l2Devices, l2Share: multi ? logicalL2 / l2Devices : 0,
    interconnectCabinets: multi ? Math.ceil(l2Devices / u.l2PerInterconnectCabinet) : 0,
    links, optics: links * 2, groups: multi ? p.cabinets * planes * u.picsPerPlane : 0,
    paramPortsPerCabinet: p.scaleOut.ioBladesPerCabinet * p.scaleOut.nicsPerIoBlade,
  };
}

/** 形态自洽性：各层数量能整除，端口面板装得下。返回问题列表，空表示通过。 */
export function validate(p: SupernodeProfile): string[] {
  const d = derive(p), u = p.scaleUp, bad: string[] = [];
  const int = (v: number, what: string) => { if (!Number.isInteger(v) || v < 0) bad.push(`${what}不是整数：${v}`); };
  if (p.cabinets < 1) bad.push('计算柜数至少为 1');
  if (u.portsPerPic % 2) bad.push('每个 PIC 的口数必须是偶数（一半去平面的第 1 台设备，一半去第 2 台）');
  if (u.l2PerPlane !== 2) bad.push('目前只支持每个平面 2 台互联设备');
  if (u.l2Rows !== u.picsPerPlane * (u.portsPerPic / 2)) bad.push('互联设备的行数应等于 PIC 数 × 每 PIC 去一台设备的口数');
  if (p.nodesPerCabinet % p.scaleOut.ioBladesPerCabinet || p.nodesPerCabinet / p.scaleOut.ioBladesPerCabinet !== p.scaleOut.nodesPerIoBlade) bad.push('IO 转换刀片对应的节点数和每柜节点数不符');
  if (p.cabinets > 1) {
    int(d.l2Devices, '互联设备台数'); int(d.l2Share, '每台设备承担的逻辑位置数');
    if (u.l2Cols !== d.l2Share * p.cabinets) bad.push(`互联设备的列数 ${u.l2Cols} 应等于 每台承担的逻辑位置 ${d.l2Share} × 计算柜数 ${p.cabinets}`);
  }
  return bad;
}

/** 一条出柜光链路：计算柜一侧的位置，和它接到的互联设备端口。 */
export interface Link { cab: number; blade: number; plane: number; pic: number; port: number; l2: number; row: number; col: number; l2port: number; group: string }
/** 一张 NPU 的位置（都从 1 起；sn 缺省视为同一个超节点）。 */
export interface NpuRef { sn?: number; cab: number; node: number; npu: number }
/** 失效集合：互联刀片 '柜-刀片'、互联设备编号、互联柜编号、光链路 '柜-平面-PIC-口'、IO 转换刀片 '柜-刀片'、参数面端口 '柜-刀片-口'。 */
export interface FailedSet { blade?: string[]; l2?: number[]; icab?: number[]; link?: string[]; io?: string[]; paramPort?: string[] }
export interface CabinetHealth { cab: number; uplinks: number; fraction: number; planes: number; groupsDown: number; paramPorts: number; paramFraction: number; nodesOffParam: number }
export interface Health { cabinets: CabinetHealth[]; minFraction: number; minPlanes: number; minParamFraction: number }
/** 各段的带宽（GB/s）。 */
export interface Capacity { npu: number; cabinetUp: number[]; paramPerNode: number[]; servicePerNode: number }

/**
 * 形态上的各种查询。端口连线规则取自官方表 1（1024 卡）：
 * PIC 的前一半口去平面的第 1 台设备，后一半去第 2 台；奇数口接奇数行，偶数口接偶数行；设备端口按列编号。
 * 小于 1024 卡时官方没有给出连线表，这里按同一个公式推：设备台数 = 出柜光口总数 ÷ 每台端口数，
 * 一台设备承担多个"平面内的设备位置"，每个位置占 计算柜数 那么多列。这是本模型的推算，不是官方给出的。
 */
export function topology(p: SupernodeProfile) {
  const d = derive(p), u = p.scaleUp, half = u.portsPerPic / 2;
  const bladeOfPlane = (plane: number) => Math.ceil(plane / u.planesPerBlade);
  const planesOfBlade = (blade: number) => Array.from({ length: u.planesPerBlade }, (_, i) => (blade - 1) * u.planesPerBlade + i + 1);
  const logicalOf = (plane: number, k: number) => (plane - 1) * u.l2PerPlane + (k - 1);          // 0 起
  const l2Of = (plane: number, k: number) => Math.floor(logicalOf(plane, k) / d.l2Share) + 1;      // 实际设备编号，1 起
  const icabOfL2 = (dev: number) => Math.ceil(dev / u.l2PerInterconnectCabinet);
  /** 一台设备承担的平面和位置。 */
  const l2Info = (dev: number) => {
    const slots = Array.from({ length: d.l2Share }, (_, i) => { const lg = (dev - 1) * d.l2Share + i; return { plane: Math.floor(lg / u.l2PerPlane) + 1, k: (lg % u.l2PerPlane) + 1 }; });
    return { dev, icab: icabOfL2(dev), slot: ((dev - 1) % u.l2PerInterconnectCabinet) + 1, slots, planes: [...new Set(slots.map((s) => s.plane))] };
  };
  const linkOf = (cab: number, plane: number, pic: number, port: number): Link => {
    const k = port <= half ? 1 : 2, row = (pic - 1) * half + ((port - 1) % half) + 1, lg = logicalOf(plane, k);
    const col = (lg % d.l2Share) * p.cabinets + cab;
    return { cab, blade: bladeOfPlane(plane), plane, pic, port, l2: l2Of(plane, k), row, col, l2port: (col - 1) * u.l2Rows + row, group: `${cab}-${plane}-${pic}` };
  };
  const peerOfL2Port = (dev: number, n: number): Link => {
    const col = Math.ceil(n / u.l2Rows), row = ((n - 1) % u.l2Rows) + 1, cab = ((col - 1) % p.cabinets) + 1;
    const lg = (dev - 1) * d.l2Share + Math.floor((col - 1) / p.cabinets), plane = Math.floor(lg / u.l2PerPlane) + 1, k = (lg % u.l2PerPlane) + 1;
    return linkOf(cab, plane, Math.ceil(row / half), (k - 1) * half + ((row - 1) % half) + 1);
  };
  const allLinks = (): Link[] => {
    const out: Link[] = []; if (!d.links) return out;
    for (let c = 1; c <= p.cabinets; c++) for (let pl = 1; pl <= d.planes; pl++) for (let q = 1; q <= u.picsPerPlane; q++) for (let r = 1; r <= u.portsPerPic; r++) out.push(linkOf(c, pl, q, r));
    return out;
  };
  /** 端口不重不漏、每台设备端口数正确、正反查一致。不通过则抛错。 */
  const selfCheck = () => {
    const bad = validate(p); if (bad.length) throw new Error(bad.join('；'));
    const links = allLinks(), seen = new Set<string>(), per: Record<number, number> = {};
    for (const l of links) {
      const key = `${l.l2}:${l.l2port}`; if (seen.has(key)) throw new Error(`重复端口 ${key}`); seen.add(key);
      if (l.l2port < 1 || l.l2port > d.l2Ports) throw new Error(`端口越界 ${key}`);
      per[l.l2] = (per[l.l2] || 0) + 1;
      const back = peerOfL2Port(l.l2, l.l2port);
      if (back.cab !== l.cab || back.plane !== l.plane || back.pic !== l.pic || back.port !== l.port) throw new Error(`反查不一致 ${key}`);
    }
    if (links.length !== d.links || Object.keys(per).length !== d.l2Devices || Object.values(per).some((v) => v !== d.l2Ports)) throw new Error('数量不符');
    return { links: links.length, l2: d.l2Devices, portsPerL2: d.l2Devices ? d.l2Ports : 0 };
  };

  /** 两张 NPU 之间的通信路径：层级（0 节点 / 1 柜 / 2 超节点 / 3 参数面）、交换级数、等价路径数、逐跳。 */
  const route = (a: NpuRef, b: NpuRef) => {
    const tier = (a.sn ?? 1) !== (b.sn ?? 1) ? 3 : a.cab !== b.cab ? 2 : a.node !== b.node ? 1 : 0;
    const A = `NPU ${a.npu}`, B = `NPU ${b.npu}`, at = (x: NpuRef) => `计算柜 ${x.cab} · 节点 ${x.node}`;
    const el = { m: '电', t: '柜内正交直连，UB' }, opt = { m: '光', t: `${u.portGbps}G，2+2 保护，UB` }, eth = { m: '光', t: `${p.scaleOut.portGbps}G，RoCE` };
    if (tier <= 1) return { tier, sw: 1, paths: u.bladesPerCabinet, pathsText: `${u.bladesPerCabinet} 块互联刀片都可达`,
      chain: [{ n: A, s: at(a), k: 'npu' }, el, { n: '灵衢互联刀片', s: 'L1 · 互联芯片 Unions', k: 'sfu' }, el, { n: B, s: at(b), k: 'npu' }] };
    if (tier === 2) return { tier, sw: 3, paths: d.logicalL2, pathsText: `${d.planes} 个平面 × 每平面 ${u.l2PerPlane} 台设备 = ${d.logicalL2} 条经互联设备的路径`,
      chain: [{ n: A, s: at(a), k: 'npu' }, el, { n: '灵衢互联刀片', s: `计算柜 ${a.cab} · L1`, k: 'sfu' }, opt, { n: '灵衢互联设备', s: '互联柜 · L2 · 5808', k: 'l2' }, opt, { n: '灵衢互联刀片', s: `计算柜 ${b.cab} · L1`, k: 'sfu' }, el, { n: B, s: at(b), k: 'npu' }] };
    return { tier, sw: 7, paths: null, pathsText: 'Spine-Leaf 无阻塞，等价多路径',
      chain: [{ n: A, s: `超节点 ${a.sn} · ${at(a)}`, k: 'npu' }, el, { n: '互联刀片', s: 'L1', k: 'sfu' }, el, { n: 'IO 转换刀片', s: 'UB 网卡 · UB→RoCE', k: 'io' }, eth, { n: 'Leaf', s: '参数面', k: 'sw' }, eth, { n: 'Spine', s: '参数面', k: 'sw' }, eth, { n: 'Leaf', s: '参数面', k: 'sw' }, eth,
        { n: 'IO 转换刀片', s: 'UB 网卡 · RoCE→UB', k: 'io' }, el, { n: '互联刀片', s: 'L1', k: 'sfu' }, el, { n: B, s: `超节点 ${b.sn} · ${at(b)}`, k: 'npu' }] };
  };

  /** 给定失效集合，每个计算柜还剩多少出柜链路、几个平面、多少参数面出口。 */
  const health = (failed: FailedSet = {}): Health => {
    const F = { blade: new Set(failed.blade), l2: new Set(failed.l2), icab: new Set(failed.icab), link: new Set(failed.link), io: new Set(failed.io), pp: new Set(failed.paramPort) };
    const cabinets: CabinetHealth[] = [];
    for (let c = 1; c <= p.cabinets; c++) {
      let up = 0, groupsDown = 0; const planes = new Set<number>();
      if (d.links) for (let pl = 1; pl <= d.planes; pl++) for (let q = 1; q <= u.picsPerPlane; q++) {
        let g = 0;
        for (let r = 1; r <= u.portsPerPic; r++) {
          const l = linkOf(c, pl, q, r);
          if (F.blade.has(`${c}-${l.blade}`) || F.l2.has(l.l2) || F.icab.has(icabOfL2(l.l2)) || F.link.has(`${c}-${pl}-${q}-${r}`)) continue;
          up++; g++; planes.add(pl);
        }
        if (!g) groupsDown++;
      }
      let pp = 0, nodesOff = 0;
      for (let b = 1; b <= p.scaleOut.ioBladesPerCabinet; b++) {
        if (F.io.has(`${c}-${b}`)) { nodesOff += p.scaleOut.nodesPerIoBlade; continue; }
        for (let n = 1; n <= p.scaleOut.nicsPerIoBlade; n++) if (!F.pp.has(`${c}-${b}-${n}`)) pp++;
      }
      cabinets.push({ cab: c, uplinks: up, fraction: d.cabinetUplinks && d.links ? up / d.cabinetUplinks : 1, planes: d.links ? planes.size : d.planes, groupsDown, paramPorts: pp, paramFraction: pp / d.paramPortsPerCabinet, nodesOffParam: nodesOff });
    }
    return { cabinets, minFraction: Math.min(...cabinets.map((x) => x.fraction)), minPlanes: Math.min(...cabinets.map((x) => x.planes)), minParamFraction: Math.min(...cabinets.map((x) => x.paramFraction)) };
  };

  /** 各段带宽（GB/s），随失效集合变化。 */
  const capacity = (failed: FailedSet = {}): Capacity => {
    const h = health(failed), gbs = (gbps: number) => gbps / 8;
    return {
      npu: u.npuBandwidthGBs,
      cabinetUp: h.cabinets.map((c) => gbs(c.uplinks * u.portGbps)),
      paramPerNode: h.cabinets.map((c) => { const alive = p.nodesPerCabinet - c.nodesOffParam; return alive ? gbs(c.paramPorts * p.scaleOut.portGbps) / alive : 0; }),
      servicePerNode: gbs(p.service.portsPerNode * p.service.portGbps),
    };
  };

  return { profile: p, d, bladeOfPlane, planesOfBlade, l2Of, l2Info, icabOfL2, linkOf, peerOfL2Port, allLinks, selfCheck, route, health, capacity };
}
export type Topology = ReturnType<typeof topology>;
