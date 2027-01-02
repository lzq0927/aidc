import {describe,it,expect} from 'vitest';
import {campusCards, consequence, example, hazardOf, impacts, parseRecoveryMap, recoveryKey, validRecovery} from '../../src/platform/impact.ts';
import {eqHours, facilityOf, RESTART_HOURS} from '../../src/remap/aidc-scenario.ts';
import {runCase,safetyNote} from '../../src/platform/verify.ts';
import {Sim} from '../../src/sim/sim.js';

describe('保障失效后的单次后果',()=>{
  for(const gen of ['gen1','gen2'] as const){
    it(gen+' 每个设施与年均模型内单次等效时长一致，严重程度不随频率变化',()=>{
      const rows=impacts(gen,{});
      expect(rows.length).toBe(facilityOf(gen).length);
      for(const x of rows){
        expect(x.annual.id).toBe(x.spec.id);
        expect(x.taskHours).toBeCloseTo(eqHours(x.spec),10);
        expect(x.share).toBeGreaterThan(0);
        expect(x.share).toBeLessThanOrEqual(1);
        expect(consequence({...x.spec,mtbfYears:10**8,absorbed:1}).cardHours).toBe(x.cardHours);
        expect(x.hazard.required).toBeTruthy();
      }
      expect(rows.map(x=>x.cardHours)).toEqual(rows.map(x=>x.cardHours).sort((a,b)=>b-a));
    });
  }
  const cbu=facilityOf('gen2').find(x=>x.id==='sn-cbu')!;
  it('备用路径从故障开始计时，较慢的替代方案不延长停运',()=>{
    const x=consequence({...cbu,repairHours:2},{...example,delay:30,alternate:60});
    expect(x.repair).toBe(150);
    expect(x.restore).toBe(60);
    expect(x.late).toBe(0);
    expect(x.cardHours).toBe(cbu.blastCards);
    expect(x.taskHours).toBeCloseTo(cbu.blastCards/campusCards+RESTART_HOURS);
    const y=consequence({...cbu,repairHours:2},{...example,delay:30,alternate:360});
    expect(y.restore).toBe(150);
    expect(y.late).toBe(90);
    expect(hazardOf(cbu,'gen2').key).toBe('capacitor');
  });
  it('受限运行不重复计重启，延误只改变条件情景',()=>{
    const x=facilityOf('gen2').find(f=>f.noRestart)!;
    expect(consequence(x).restart).toBe(0);
    const before=impacts('gen2',{}).find(r=>r.spec.id===x.id)!;
    const after=impacts('gen2',{[x.id]:{...example,delay:120}}).find(r=>r.spec.id===x.id)!;
    expect(after.annual).toEqual(before.annual);
    expect(after.cardHours-before.cardHours).toBeCloseTo(x.blastCards*2);
  });
  it('过滤无效时间、无效记录和跨代设备',()=>{
    for(const patch of [{rto:0},{delay:-1},{rto:NaN},{alternate:0},{delay:Infinity},{evidence:'x'.repeat(241)}]){
      const bad={...example,...patch};
      expect(validRecovery(bad)).toBe(false);
      expect(()=>consequence(cbu,bad)).toThrow(RangeError);
    }
    const raw={'sn-cbu':example,'bess':null,'wrong':example};
    expect(parseRecoveryMap(raw,'gen1')).toEqual({});
    expect(parseRecoveryMap(raw,'gen2')).toEqual({'sn-cbu':example});
    expect(recoveryKey('gen1')).not.toEqual(recoveryKey('gen2'));
  });
});

describe('事件级暴露观测',()=>{
  it('市电失压叠加两路 UPS 故障，实际观测到失电',()=>{
    const r=runCase('preset:grid_ups',{sec:30});
    expect(r.exposure.maxUnpowered).toBeGreaterThan(0);
    expect(r.exposure.unpoweredSeconds).toBeGreaterThan(0);
    expect(r.exposure.unpoweredSeconds).toBeLessThanOrEqual(31);
    expect(r.exposure.peakC).toBeGreaterThan(0);
    expect(safetyNote(r.exposure)).toContain('需复核');
  },300000);
  it('两个柜同一时间过温时，记录时长不按柜数叠加，重置不继承峰值',()=>{
    const sim=new Sim(42) as any;
    expect(safetyNote(sim.ep.exposure)).toContain('缺少');
    const progress:number[]=[];
    sim.advance(2,false,(v:number)=>progress.push(v));
    expect(progress.at(-1)).toBe(100);
    sim.inject('ups_1_1_A','UPS-hard');
    const rs=sim.sns['1-1'].racks;
    rs[0].temp=110;rs[1].temp=110;
    sim.stepRacks(0.25);
    expect(sim.ep.exposure.maxThermalOff).toBe(2);
    expect(sim.ep.exposure.firstTrip).toBe(0);
    expect(sim.ep.exposure.hotSeconds).toBe(0.25);
    expect(safetyNote(sim.ep.exposure)).toContain('过温下电');
    const start=sim.ep.start;
    sim.joinEpisodes=true;
    Object.assign(sim.ep,{state:'contained',conRec:1,calm:11});
    sim.t+=15;
    sim.beginEpisode('second','1','power');
    expect(sim.ep.start).toBe(start);
    expect(sim.ep.conRec).toBeNull();
    expect(sim.ep.exposure.maxThermalOff).toBe(2);
    sim.reset();
    expect(sim.joinEpisodes).toBe(false);
    expect(sim.ep.exposure.peakC).toBeNull();
  },300000);
});

describe('冷源故障时的热备准入',()=>{
  for(const gen of ['gen1','gen2'] as const){
    it(gen+' 空闲柜不能掩盖同分区失冷，先建后切须再次核对目标',()=>{
      const sim=new Sim(7,{gen}) as any;
      const j=sim.jobs.find((job:any)=>job.kind!=='train');
      const source=j.sn;
      const spare=sim.snList.find((sn:any)=>!sim.busy.has(sn.id) && sim.canTakeLoad(sn));
      const pod=sim.pods[spare.pod];
      expect(spare.temp).toBeLessThan(85);
      const baseline=sim.kpi.spare;
      pod.tfws=40;
      sim.stepKpi(0);
      expect(sim.kpi.spare).toBeLessThan(baseline);
      expect(sim.canTakeLoad(spare)).toBe(false);
      const target=sim.findTarget(j,0);
      expect(sim.sns[target].pod).not.toBe(spare.pod);
      sim.busy.delete(target);
      pod.tfws=25;
      expect(sim.canTakeLoad(spare)).toBe(true);
      spare.cdu.flow=0.89;
      expect(sim.canTakeLoad(spare)).toBe(false);
      spare.cdu.flow=1;
      pod.tair=36;
      expect(sim.canTakeLoad(spare)).toBe(false);
      pod.tair=25;
      Object.assign(j,{state:'scaling',target:spare.id,timer:1});
      sim.busy.add(spare.id);
      pod.tfws=26;
      sim.stepJob(j,1,new Set());
      expect(j).toMatchObject({sn:source,state:'running',target:null});
      expect(sim.busy.has(spare.id)).toBe(false);
      expect(sim.events.some((e:any)=>e.msg.includes('取消切流'))).toBe(true);
    },300000);
  }
});
