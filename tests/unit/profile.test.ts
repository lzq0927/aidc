// 超节点形态：各种规模的派生数量、连线自检、和 950 原模型的一致性、失效后的健康度与带宽
import { describe, expect, it } from 'vitest';
import { derive, topology, validate } from '../../src/model/profile.ts';
import { ATLAS950, PROFILES, variant, profileById } from '../../src/data/profiles.ts';
import * as legacy from '../../src/model/atlas950.ts';

describe('派生数量', () => {
  it('1024 卡形态', () => {
    expect(derive(ATLAS950)).toMatchObject({ npus: 1024, cpus: 256, nodes: 128, planes: 8, bladePorts: 32, cabinetUplinks: 128, l2Ports: 128, l2Devices: 16, l2Share: 1, interconnectCabinets: 4, links: 2048, optics: 4096, groups: 512, paramPortsPerCabinet: 16 });
  });
  it.each([[8, 512, 8, 2, 2], [4, 256, 4, 4, 1], [2, 128, 2, 8, 1]])('%i 个计算柜：%i 卡、%i 台互联设备、每台承担 %i 个位置、%i 个互联柜', (cabinets, npus, l2, share, icabs) => {
    expect(derive(variant(ATLAS950, { cabinets }))).toMatchObject({ npus, l2Devices: l2, l2Share: share, interconnectCabinets: icabs, links: cabinets * 128 });
  });
  it('单柜 64 卡不需要互联柜', () => expect(derive(variant(ATLAS950, { cabinets: 1 }))).toMatchObject({ npus: 64, l2Devices: 0, interconnectCabinets: 0, links: 0, optics: 0 }));
  it('互联柜按官方正文口径（每柜 8 台）是 2 个', () => expect(derive(variant(ATLAS950, { l2PerInterconnectCabinet: 8 })).interconnectCabinets).toBe(2));
  it('16 张网卡时每柜参数面出口 32 个', () => expect(derive(variant(ATLAS950, { nics: 16 })).paramPortsPerCabinet).toBe(32));
});

describe('自检', () => {
  it.each(PROFILES.map((p) => [p.id, p] as const))('%s 通过', (_id, p) => {
    expect(validate(p)).toEqual([]);
    const d = derive(p); expect(topology(p).selfCheck()).toEqual({ links: d.links, l2: d.l2Devices, portsPerL2: d.l2Devices ? 128 : 0 });
  });
  it('两种互联柜口径都通过', () => { for (const n of [4, 8]) expect(() => topology(variant(ATLAS950, { l2PerInterconnectCabinet: n })).selfCheck()).not.toThrow(); });
  it('不自洽的形态会被指出', () => {
    const bad = structuredClone(ATLAS950); bad.cabinets = 3;
    expect(validate(bad).length).toBeGreaterThan(0); expect(() => topology(bad).selfCheck()).toThrow();
  });
  it('按标识取形态', () => { expect(profileById('atlas950-1024')).toBe(ATLAS950); expect(profileById('atlas950-256')!.cabinets).toBe(4); });
});

describe('1024 卡时和原来写死的 950 模型逐条一致', () => {
  const t = topology(ATLAS950);
  it('2048 条链路的设备、行、列、端口都相同', () => {
    const a = t.allLinks(), b = legacy.allLinks();
    expect(a).toHaveLength(b.length);
    for (let i = 0; i < a.length; i++) expect([a[i].cab, a[i].plane, a[i].pic, a[i].port, a[i].l2, a[i].row, a[i].col, a[i].l2port, a[i].blade]).toEqual([b[i].cab, b[i].plane, b[i].pic, b[i].port, b[i].l2, b[i].row, b[i].col, b[i].l2port, b[i].sfu]);
  });
  it('端口反查相同', () => { for (const [dev, n] of [[1, 1], [3, 42], [16, 128], [8, 77]]) expect(t.peerOfL2Port(dev, n)).toMatchObject({ cab: legacy.peerOfL2Port(dev, n).cab, plane: legacy.peerOfL2Port(dev, n).plane, pic: legacy.peerOfL2Port(dev, n).pic, port: legacy.peerOfL2Port(dev, n).port }); });
  it('互联设备所在的互联柜和平面相同', () => { for (let dv = 1; dv <= 16; dv++) { const a = t.l2Info(dv), b = legacy.l2Info(dv); expect([a.icab, a.slot, a.planes]).toEqual([b.icab, b.slot, [b.plane]]); } });
});

describe('小规模的连线（按同一公式推算）', () => {
  it('256 卡：4 台设备，每台承担 4 个位置，每个位置占 4 列', () => {
    const t = topology(variant(ATLAS950, { cabinets: 4 }));
    expect(t.l2Info(1).slots).toEqual([{ plane: 1, k: 1 }, { plane: 1, k: 2 }, { plane: 2, k: 1 }, { plane: 2, k: 2 }]);
    expect(t.linkOf(1, 1, 1, 1)).toMatchObject({ l2: 1, col: 1 }); expect(t.linkOf(1, 1, 1, 3)).toMatchObject({ l2: 1, col: 5 }); expect(t.linkOf(4, 8, 4, 4)).toMatchObject({ l2: 4, col: 16, row: 8, l2port: 128 });
  });
});

describe('失效后的健康度和带宽', () => {
  const t = topology(ATLAS950);
  it('没有失效', () => { const h = t.health(); expect(h).toMatchObject({ minFraction: 1, minPlanes: 8, minParamFraction: 1 }); expect(t.capacity().cabinetUp[0]).toBe(12800); });
  it('一个互联柜离线：每柜剩 75%、6 个平面，出柜带宽 9600 GB/s', () => { const f = { icab: [1] }; expect(t.health(f)).toMatchObject({ minFraction: 0.75, minPlanes: 6 }); expect(t.capacity(f).cabinetUp.every((v) => v === 9600)).toBe(true); });
  it('一台互联设备失效：每柜少 8 条', () => expect(t.health({ l2: [5] }).cabinets.every((c) => c.uplinks === 120 && c.planes === 8)).toBe(true));
  it('一块互联刀片失效：只影响本柜', () => { const h = t.health({ blade: ['3-2'] }); expect(h.cabinets[2]).toMatchObject({ uplinks: 96, planes: 6, groupsDown: 8 }); expect(h.cabinets[0].uplinks).toBe(128); });
  it('一块 IO 转换刀片失效：4 个节点没有参数面，其余节点的出口不变', () => {
    const f = { io: ['2-1'] }, h = t.health(f); expect(h.cabinets[1]).toMatchObject({ paramPorts: 8, nodesOffParam: 4, paramFraction: 0.5 });
    const c = t.capacity(f); expect(c.paramPerNode[0]).toBe(200); expect(c.paramPerNode[1]).toBe(200);
  });
  it('参数面一个端口失效：这个柜的出口少 1/16', () => expect(t.health({ paramPort: ['1-1-3'] }).cabinets[0].paramPorts).toBe(15));
  it('业务面每节点 6.25 GB/s，NPU 单向 840 GB/s', () => expect(t.capacity()).toMatchObject({ servicePerNode: 6.25, npu: 840 }));
  it('256 卡时一个互联柜（4 台设备）全部离线，超节点内没有跨柜链路', () => expect(topology(variant(ATLAS950, { cabinets: 4 })).health({ icab: [1] }).minFraction).toBe(0));
});

describe('通信路径', () => {
  it('四个层级的交换级数', () => {
    const t = topology(ATLAS950), a = { cab: 1, node: 1, npu: 1 };
    expect(t.route(a, { cab: 1, node: 1, npu: 2 })).toMatchObject({ tier: 0, sw: 1 }); expect(t.route(a, { cab: 1, node: 2, npu: 1 })).toMatchObject({ tier: 1, sw: 1 });
    expect(t.route(a, { cab: 2, node: 1, npu: 1 })).toMatchObject({ tier: 2, sw: 3, paths: 16 }); expect(t.route({ sn: 1, ...a }, { sn: 2, ...a })).toMatchObject({ tier: 3, sw: 7 });
  });
});
