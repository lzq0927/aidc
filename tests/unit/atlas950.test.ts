// T1–T3：超节点形态自检、官方数字核对、通信路径、出柜链路健康度
import { describe, expect, it } from 'vitest';
import { T, N, BW, FAULTS, FAULT_GROUPS, allLinks, linkOf, peerOfL2Port, l2Info, l2Of, planesOfSfu, route, selfCheck, uplinkHealth } from '../../src/model/atlas950.ts';

describe('形态自检', () => {
  it('端口不重不漏，正反查一致', () => {
    expect(selfCheck()).toEqual({ links: 2048, l2: 16, portsPerL2: 128 });
  });
  it('每个 2+2 保护组是 4 个口，各有 2 个去平面的两台设备', () => {
    const groups = new Map<string, number[]>();
    for (const l of allLinks()) groups.set(l.group, [...(groups.get(l.group) ?? []), l.l2]);
    expect(groups.size).toBe(512);
    for (const devs of groups.values()) {
      expect(devs).toHaveLength(4);
      const count = new Map<number, number>(); for (const d of devs) count.set(d, (count.get(d) ?? 0) + 1);
      expect([...count.values()]).toEqual([2, 2]);
    }
  });
});

// 每一条对应官方资料里的一个数；出处见 docs/design/08 第 1.1 节
describe('官方数字', () => {
  it.each([
    ['计算柜', T.cabs, 16], ['互联柜', T.icabs, 4], ['NPU', N.npus, 1024], ['CPU', N.cpus, 256], ['每柜 NPU', N.npuPerCab, 64],
    ['每柜互联刀片', T.sfus, 4], ['每块互联刀片光口', N.sfuPorts, 32], ['互联刀片接口总数', T.cabs * T.sfus * N.sfuPorts, 2048],
    ['互联设备', N.l2s, 16], ['每台互联设备端口', N.l2Ports, 128], ['平面', T.planes, 8], ['每平面互联设备', T.l2PerPlane, 2],
    ['每柜 IO 转换刀片', T.ios, 2], ['光模块', N.optics, 4096],
  ])('%s = %i', (_name, got, want) => expect(got).toBe(want));
  it('整机互联带宽 1024 × 1.68 TB/s ≈ 1.72 PB/s', () => expect((N.npus * BW.npu.v) / 1000).toBeCloseTo(1.72, 2));
  it('互联设备数 = 接口总数 ÷ 每台端口数', () => expect((T.cabs * T.sfus * N.sfuPorts) / N.l2Ports).toBe(N.l2s));
});

describe('端口连线规则（官方表 1）', () => {
  it('PIC 的 1/2 口去平面的第 1 台设备，3/4 口去第 2 台', () => {
    expect(linkOf(1, 1, 1, 1).l2).toBe(l2Of(1, 1)); expect(linkOf(1, 1, 1, 2).l2).toBe(l2Of(1, 1));
    expect(linkOf(1, 1, 1, 3).l2).toBe(l2Of(1, 2)); expect(linkOf(1, 1, 1, 4).l2).toBe(l2Of(1, 2));
  });
  it('奇数口接奇数行，偶数口接偶数行；PIC k 用第 2k−1、2k 行', () => {
    expect(linkOf(1, 1, 1, 1).row).toBe(1); expect(linkOf(1, 1, 1, 2).row).toBe(2);
    expect(linkOf(1, 1, 2, 1).row).toBe(3); expect(linkOf(1, 1, 4, 4).row).toBe(8);
  });
  it('设备端口按列编号，一列对应一个计算柜', () => {
    expect(linkOf(1, 1, 1, 1).l2port).toBe(1); expect(linkOf(2, 1, 1, 1).l2port).toBe(9); expect(linkOf(16, 1, 4, 2).l2port).toBe(128);
    expect(peerOfL2Port(3, 42)).toMatchObject({ cab: 6, plane: 2, pic: 1, port: 2 });
  });
  it('互联刀片 s 提供平面 2s−1 和 2s，对应互联柜 s', () => {
    expect(planesOfSfu(3)).toEqual([5, 6]); expect(l2Info(l2Of(5, 1)).icab).toBe(3); expect(l2Info(16)).toMatchObject({ plane: 8, k: 2, icab: 4, slot: 4 });
  });
});

describe('通信路径', () => {
  it.each([
    ['同节点', { cab: 1, node: 1, npu: 1 }, { cab: 1, node: 1, npu: 5 }, 0, 1],
    ['同柜', { cab: 1, node: 1, npu: 1 }, { cab: 1, node: 6, npu: 3 }, 1, 1],
    ['跨柜', { cab: 1, node: 1, npu: 1 }, { cab: 12, node: 4, npu: 2 }, 2, 3],
    ['跨超节点', { sn: 1, cab: 1, node: 1, npu: 1 }, { sn: 2, cab: 7, node: 3, npu: 8 }, 3, 7],
  ])('%s：层级 %#', (_n, a, b, tier, sw) => { const r = route(a, b); expect(r.tier).toBe(tier); expect(r.sw).toBe(sw); });
  it('跨柜有 16 台互联设备可选', () => expect(route({ cab: 1, node: 1, npu: 1 }, { cab: 2, node: 1, npu: 1 }).paths).toBe(16));
});

describe('出柜链路健康度', () => {
  it('没有失效时每柜 128 条、8 个平面', () => { const h = uplinkHealth(); expect(h.min).toBe(1); expect(h.planesMin).toBe(8); });
  it('一个互联柜离线：少 2 个平面，每柜剩 75%', () => { const h = uplinkHealth({ icab: [1] }); expect(h.min).toBe(0.75); expect(h.planesMin).toBe(6); });
  it('一台互联设备失效：每柜少 8 条，平面还在', () => { const h = uplinkHealth({ l2: [1] }); expect(h.cabs[0].up).toBe(120); expect(h.planesMin).toBe(8); });
  it('一块互联刀片失效：只影响本柜，剩 96 条', () => { const h = uplinkHealth({ sfu: ['3-2'] }); expect(h.cabs[2]).toMatchObject({ up: 96, planes: 6, groupsDown: 8 }); expect(h.cabs[0].up).toBe(128); });
  it('一个保护组用尽：本柜少 4 条', () => { const h = uplinkHealth({ link: ['1-1-1-1', '1-1-1-2', '1-1-1-3', '1-1-1-4'] }); expect(h.cabs[0]).toMatchObject({ up: 124, groupsDown: 1, planes: 8 }); });
});

describe('官方故障域表', () => {
  it('19 类官方故障对象加 1 类参数面交换机，分组不重不漏', () => {
    expect(FAULTS).toHaveLength(20);
    const ids = FAULT_GROUPS.flatMap(([, list]) => list).sort((a, b) => a - b);
    expect(ids).toEqual(FAULTS.map((f) => f.id));
  });
});
