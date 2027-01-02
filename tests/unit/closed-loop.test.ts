import { describe, it, expect, vi, afterEach } from 'vitest';
import { casesOf, matchCase } from '../../src/platform/cases.ts';
import { risks } from '../../src/platform/risks.ts';
import { facilityLoss } from '../../src/remap/aidc-scenario.ts';
import { init, get, set, toggleMechanism } from '../../src/platform/design.ts';
import { normalize, parseGuest, PROTOCOL } from '../../src/platform/bridge.ts';
import { add, all, reset, remove } from '../../src/platform/feedback.ts';
import { FEEDBACK_EDGES } from '../../src/platform/stages.ts';
import { parseCatalog, MECH, MODE, repairOverride, demandOverride } from '../../src/data/catalog.ts';
import { register, unregister } from '../../src/platform/source.ts';
import { INCIDENTS } from '../../src/platform/field.ts';

describe('风险交接', () => {
  for (const gen of ['gen1','gen2'] as const) {
    it(gen + ' 所有可评测风险和已映射事件都可精确定位', () => {
      const list = casesOf(gen);
      for (const c of list) if (!c.modeId.startsWith('preset:')) expect(MODE[c.modeId].gen ?? gen).toBe(gen);
      for (const r of risks(gen)) {
        expect(matchCase(list,r.id)?.modeId ?? null, r.id).toBe(r.drive);
        for (const mode of r.modes) expect(matchCase(list,r.id+'|'+mode.id)?.risk.id).toBe(r.id);
      }
      for (const e of INCIDENTS.filter(x=>x.gen===gen && x.mode)) {
        expect(matchCase(list,e.facility+'|'+e.mode)?.modeId).toBe(e.mode);
      }
      expect(matchCase(list,'missing')).toBeUndefined();
    });
  }
  it('同一 CBU 故障的年损失随故障间隔变化，基线保持不变', () => {
    const row = (loss:ReturnType<typeof facilityLoss>) => loss.rows.find(x=>x.id==='sn-cbu')!.hoursPerYear;
    const before = facilityLoss('gen2'), trial = facilityLoss('gen2',{mtbf:{id:'sn-cbu',years:8}});
    expect(row(trial)).toBeCloseTo(row(before)*1.5,8);
    expect(facilityLoss('gen2')).toEqual(before);
  });
  it('各代方案独立，停用的机制不重复计为对照', () => {
    const memory = new Map();
    vi.stubGlobal('localStorage',{getItem:(k:string)=>memory.get(k),setItem:(k:string,v:string)=>memory.set(k,v)});
    try {
      init('gen2'); set({risk:'sn-cbu'}); toggleMechanism('P-CBU');
      init('gen1'); expect(get().mechOff).toEqual([]); set({risk:'cool-cdu'});
      init('gen2'); expect(get().risk).toBe('sn-cbu');
      expect(get().mechOff).toEqual(['P-CBU']);
      const c = matchCase(casesOf('gen2',get().mechOff),'sn-cbu')!;
      expect(c.modeId).toBe('preset:g2_cbu');
      expect(c.mechIds).not.toContain('P-CBU');
      expect(c.degrade).toContain('I-PCAP');
    } finally { vi.unstubAllGlobals(); init('gen1'); }
  });
});

describe('回馈与内网接入', () => {
  const sample = {kind:'review',title:'复核',detail:'测试'};
  it('仅允许六条逆向边，拒绝伪造状态、越权方向与无效字段', () => {
    for (const {from,to} of FEEDBACK_EDGES) {
      const msg = {p:PROTOCOL,type:'feedback',items:[{...sample,to,from:'analyze',status:'accepted'}]};
      expect(parseGuest(msg,from)).toEqual({type:'feedback',items:[{...sample,to}]});
      expect(parseGuest(msg,to)).toBeNull();
      expect(parseGuest({...msg,items:[...msg.items,{...sample,to,kind:'invalid'}]},from)).toBeNull();
    }
    expect(parseGuest({p:PROTOCOL,type:'navigate',stage:'design',anchor:'../field'},'field')).toBeNull();
    expect(parseGuest({p:PROTOCOL,type:'feedback',items:{}},'verify')).toBeNull();
  });
  it('校验 iframe 地址和精确来源',()=>{
    const cfg={stage:'design' as const,url:'https://example.test/design'};
    expect(normalize(cfg)?.origin).toBe('https://example.test');
    for(const origin of ['*','https://else.test','null']) expect(normalize({...cfg,origin})).toBeNull();
    for(const url of ['','abc','data:,','https://name:password@example.test']) expect(normalize({...cfg,url})).toBeNull();
  });
  it('恢复示例不删除用户回馈',()=>{
    const f=add({...sample,kind:'review',source:'local',from:'verify',to:'design'});
    reset(); expect(all()).toContain(f); remove(f.id);
  });
});

describe('内网增量数据',()=>{
  const base = {id:'test-site',label:'模拟区域',note:'仅测试'};
  afterEach(()=>unregister(base.id));
  it('模式、修复时间和机制概率同步到运行库及索引',()=>{
    register(parseCatalog({...base,modes:[{id:'UPS-example',base:'UPS-hard',name:'备用模式'}],
      mechs:[{id:'P-GEN',p:.8}],rates:{'UPS-hard':{repairHours:3,perYear:.3}}}));
    expect(MODE['UPS-example'].at).toBe('ups');
    expect(MODE['UPS-hard'].perYear).toBe(.3);
    expect(repairOverride('UPS-hard')).toBe(10800);
    expect(MECH['P-GEN'].p).toBe(.8);
    expect(demandOverride('P-GEN','gen1')).toBeCloseTo(.2);
  });
  it('修改机制说明不会改变按需失败概率来源',()=>{
    register(parseCatalog({...base,mechs:[{id:'P-GEN',desc:'新说明'}]}));
    expect(demandOverride('P-GEN','gen1')).toBeUndefined();
  });
  it('拒绝未知 id、HTML、非法概率与重复覆盖',()=>{
    for (const patch of [{rates:{unknown:{perYear:1}}},{mechs:[{id:'P-GEN',p:1.1}]},
      {note:'<b>错误</b>'},{mechs:[{id:'P-GEN'},{id:'P-GEN'}]}]) expect(()=>parseCatalog({...base,...patch})).toThrow();
  });
});
