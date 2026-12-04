// 模型资产清单：定义、校验、命名约定
import { describe, expect, it } from 'vitest';
import { parseManifest, requiredNodes, checkModel, routeOf, BUILTIN_MANIFEST, ASSETS_VERSION } from '../../src/model/assets.ts';
import { ATLAS950 } from '../../src/data/profiles.ts';

const entry = { file: 'rack-atlas950.glb', size: [0.6, 2.25, 1.4] as [number, number, number], route: 'vendor' as const, source: '示例' };

describe('资产清单', () => {
  it('内置清单是空的：全部设备走代码生成的外形', () => { expect(parseManifest(BUILTIN_MANIFEST).version).toBe(ASSETS_VERSION); expect(routeOf(BUILTIN_MANIFEST, 'rack')).toBe('procedural'); });
  it('合法的清单能读', () => expect(routeOf(parseManifest({ version: ASSETS_VERSION, devices: { rack: entry } }), 'rack')).toBe('vendor'));
  it('文件不是 glb、尺寸不是正数、路线不认识：拒绝并指出字段', () => {
    expect(() => parseManifest({ version: ASSETS_VERSION, devices: { rack: { ...entry, file: 'a.obj' } } })).toThrow(/devices\.rack\.file/);
    expect(() => parseManifest({ version: ASSETS_VERSION, devices: { rack: { ...entry, size: [0, 1, 1] } } })).toThrow(/devices\.rack\.size/);
    expect(() => parseManifest({ version: ASSETS_VERSION, devices: { rack: { ...entry, route: 'photo' } } })).toThrow(/devices\.rack\.route/);
  });
});

describe('命名约定', () => {
  const need = requiredNodes('rack', ATLAS950);
  it('计算柜：8 个节点、64 张 NPU、4 块互联刀片、128 只光模块、2 块 IO 转换刀片、5 个接口', () => {
    expect(need.filter((x) => /^node_\d+$/.test(x))).toHaveLength(8); expect(need.filter((x) => /npu_/.test(x))).toHaveLength(64);
    expect(need.filter((x) => /^sfu_\d+$/.test(x))).toHaveLength(4); expect(need.filter((x) => /optic_/.test(x))).toHaveLength(128);
    expect(need.filter((x) => /^io_/.test(x))).toHaveLength(2); expect(need.filter((x) => /^anchor_/.test(x))).toHaveLength(5);
  });
  it('互联柜：4 台互联设备', () => expect(requiredNodes('ic', ATLAS950).filter((x) => /^l2_/.test(x))).toHaveLength(4));
  it('尺寸和节点都对：通过', () => expect(checkModel('rack', entry, ATLAS950, need, [0.6, 2.25, 1.4])).toEqual([]));
  it('尺寸差 5%、少了节点：都指出来', () => {
    const bad = checkModel('rack', entry, ATLAS950, need.filter((x) => x !== 'sfu_3' && x !== 'node_2/npu_5'), [0.63, 2.25, 1.4]);
    expect(bad).toHaveLength(2); expect(bad[0]).toMatch(/宽/); expect(bad[1]).toMatch(/缺少 2 个命名节点/);
  });
  it('代码生成的外形不要求命名节点', () => expect(checkModel('rack', { ...entry, route: 'procedural' }, ATLAS950, [], [0.6, 2.25, 1.4])).toEqual([]));
});
