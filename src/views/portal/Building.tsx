// 首页只画一栋楼的结构。正交投影和深度排序都在这里做，避免为首屏创建全园区 WebGL 上下文。
// 每层缓存成一张透明画布，展开、合拢和高亮不需要重新生成设备。
import { useLayoutEffect, useRef, useState } from 'react';
import { CAMPUS } from '../../model/campus.ts';
import { genNow } from '../shell/scene-switch.ts';

type Point = [number, number, number];
type Paint = [string, string, string];
const steel: Paint = ['#f5fbff', '#b0c6e5', '#657fa7'];
const white: Paint = ['#fff', '#e4efff', '#98b3d7'];
const dark: Paint = ['#517bae', '#243f66', '#142849'];
const blue: Paint = ['#71c7ff', '#277fec', '#1052b9'];
const ice: Paint = ['#c6faff','#5edaff','#0ba7ff'];
const levels = ['制冷层', '算力层', '供电层', '屋面层'];

function drawFloor(canvas: HTMLCanvasElement, floor: number, gen2: boolean) {
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(2,0,0,2,0,0);
  ctx.clearRect(0,0,640,310);
  const project = ([x,z,y]: Point): [number,number] => [309 + .96*x - .76*z, 172 + .227*x + .29*z - y];
  function path(points: Point[], color: string, width = 0) {
    ctx.beginPath();
    points.forEach((p,i) => i ? ctx.lineTo(...project(p)) : ctx.moveTo(...project(p)));
    if (width) { ctx.lineWidth = width; ctx.strokeStyle = color; ctx.stroke(); }
    else { ctx.closePath(); ctx.fillStyle = color; ctx.fill(); }
  }
  function box(x:number,z:number,y:number,w:number,d:number,h:number,[top,front,side]: Paint) {
    const a=x-w/2, b=x+w/2, c=z-d/2, e=z+d/2, t=y+h;
    path([[a,e,y],[b,e,y],[b,e,t],[a,e,t]],front);
    path([[b,c,y],[b,e,y],[b,e,t],[b,c,t]],side);
    path([[a,c,t],[b,c,t],[b,e,t],[a,e,t]],top);
    if (w>4 && h>3) path([[a,e,t],[b,e,t],[b,c,t]],'#ffffff9c',.65);
  }
  function fan(x:number,z:number,y:number,r:number) {
    const [cx,cy] = project([x,z,y]);
    ctx.save(); ctx.translate(cx,cy); ctx.scale(1.2,.37);
    for (const [s,c] of [[1,'#788faf'],[.93,'#e2ecfb'],[.84,'#284467'],[.61,'#47658e'],[.24,'#99b3d4']] as const) {
      ctx.fillStyle=c; ctx.beginPath(); ctx.arc(0,0,r*s,0,2*Math.PI); ctx.fill();
    }
    for(let i=0;i<9;i++) {
      ctx.rotate(Math.PI*2/9); ctx.fillStyle='#7593b4'; ctx.fillRect(r*.19,0,r*.59,1.3);
    }
    ctx.restore();
  }
  // 楼板、边梁与设备投影
  ctx.shadowColor = floor ? '#1a529f66' : '#245ec492';
  ctx.shadowBlur=40; ctx.shadowOffsetY=30;
  box(0,0,-9,358,264,7,steel);
  ctx.shadowColor='transparent'; ctx.shadowOffsetY=0;
  box(0,0,-5,359,265,2,blue);
  box(0,0,-3,360,266,3,white);
  box(0,0,0,349,256,1,steel);
  box(0,0,1,342,249,.5,['#91accd','','']);
  for(let x=-160;x<=160;x+=16) path([[x,-125,2],[x,125,2]],'#d2e6ff',.45);
  for(let z=-120;z<=120;z+=16) path([[-170,z,2],[170,z,2]],'#c4dcf7',.45);
  const shadow = (x:number,z:number,w:number,d:number) => {
    box(x-3,z-2,2,w+10,d+7,.2,['#264b8299','','']);
  };
  // 外围冷却管道、双路母线
  for(const x of [-163,163]) for(const dx of [-3,3]) box(x+dx,0,2,3,240,4,dx<0 ? blue : ice);
  if(floor===3) {
    // 屋面机组按各分区设备数排列，风机为示意
    const n = CAMPUS.pod.towers * CAMPUS.podsPerBuilding;
    const cols = n === 52 ? 13 : 12;
    for(let row=0;row<4;row++) {
      const z=[-99,-58,58,99][row];
      shadow(0,z,308,36);
      for(let i=0;i<cols;i++) {
        const x=(i-(cols-1)/2)*24;
        box(x,z,2,22,34,17,steel);
        box(x,z+17,4,19,1,12,dark);
        for(let j=0;j<5;j++) box(x,z+18,5+j*2,19,.5,.55,steel);
        box(x,z,19,23,35,2,white);
        for(const dz of [-8,8]) fan(x,z+dz,21,gen2? 6:7.6);
      }
    }
    for(const z of [-19,19]) for(let i=0;i<8;i++) {
      const x=-133+i*38;
      box(x,z,2,34,27,18,white);
      for(let k=-14;k<=14;k+=4) box(x+k,z,2,.9,27.5,17,steel);
      box(x,z,20,35,28,2,steel);
      box(x,z,22,31,24,.5,white);
    }
  } else {
    const rows=floor===1 ? 7 : 5, cols=floor===1 ? 18 : 12;
    for(let r=0;r<rows;r++) {
      const z=(r-(rows-1)/2)*(floor===1?33:47);
      shadow(0,z,304,24);
      for(let i=0;i<cols;i++) {
        const x=(i-(cols-1)/2)*(floor===1?17:26);
        if(floor===1) {
          box(x,z,2,15,20,35,dark);
          for(let j=0;j<10;j++) {
            box(x,z+10,4+j*3,13,.5,.6,steel);
            box(x-5,z+10.6,5+j*3,1.6,.5,1,ice);
          }
          box(x,z,37,14,18,1,steel);
          box(x+6,z,3,1,21,32,blue);
        } else if(floor===2) {
          box(x,z,2,24,28,32,white);
          box(x,z+14,4,21,1,27,steel);
          box(x,z+15,21,13,1,7,dark);
          box(x,z+16,23,8,1,3,ice);
          for(let j=0;j<4;j++) box(x,z+15,6+j*2,15,1,1,dark);
          box(x+10,z+15,4,1.5,1,27,blue);
        } else {
          box(x,z,2,23,30,22,steel);
          box(x,z+15,4,19,1,17,dark);
          fan(x,z,24,8);
          for(const dx of [-6,6]) box(x+dx,z+17,3,3,3,28,dx>0?blue:ice);
        }
      }
      const rail=floor===0?33:40;
      for(const dz of [12,16]) box(0,z+dz,rail,318,2,2.5,dz===12?blue:ice);
      for(const x of [-151,-50,50,151]) box(x,z+13,2,2,2,rail,steel);
    }
    // 玻璃幕墙、立柱和灯带
    box(0,0,2,348,254,40,['#eefbff18','#78bcff59','#3075c563']);
    for(let i=-6;i<=6;i++) box(i*28.5,128,2,3,4,44,white);
    for(let i=-5;i<=5;i++) box(173,i*25,2,4,3,44,steel);
    for(const y of [4,39]) box(0,0,y,352,260,2,['#ffffff1f','#ebf9ff','#ccedff']);
    box(0,0,42,354,262,3,['#e5f5ff2e','#fcfeff','#c3d8ed']);
  }
  for(const x of [-177,177]) box(x,131,-7,4,4,7,ice);
  path([[-179,133,-4],[179,133,-4],[179,-133,-4]],'#99efff',1.2);
}

export function Building({ onLayer }: { onLayer: (index: number) => void }) {
  const [compact, setCompact] = useState(false);
  const [focus,setFocus] = useState(-1);
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    root.current?.querySelectorAll('canvas').forEach((c,i) => drawFloor(c,i,genNow()==='gen2'));
  },[]);
  return <div ref={root} className={'pt-building' + (compact ? ' compact' : '')} aria-label="机房楼分层结构示意">
    <div className="pt-base" />
    {levels.map((label,i) => <canvas key={label} className={focus===i?'lit':''} width="1280" height="620"
      style={{bottom: (compact?10:0)+i*(compact?10.3:16.2)+'%'}} aria-hidden="true" />)}
    {levels.map((label,i) => <button key={i} className="pt-pin" style={{bottom:(compact?32:22)+i*(compact?10.3:16.2)+'%'}}
      onMouseEnter={()=>setFocus(i)} onMouseLeave={()=>setFocus(-1)} onFocus={()=>setFocus(i)} onBlur={()=>setFocus(-1)}
      onClick={()=>onLayer(i)} title={'查看'+label+'分析'}><i/>{label}</button>)}
    <button className="pt-stack" onClick={()=>setCompact(!compact)} aria-pressed={compact}>
      <svg viewBox="0 0 24 24"><path d="m2 7 10-5 10 5-10 5zm0 5 10 5 10-5M2 17l10 5 10-5"/></svg>
      {compact?'展开楼层':'合并楼层'}
    </button>
  </div>;
}
