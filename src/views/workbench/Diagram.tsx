import { useEffect, useRef, useState, type ReactNode } from 'react';
import './diagram.css';

/** 缩放只影响容器，保留 SVG 的工程坐标和导出尺寸。 */
export function Diagram({children,title}:{children:ReactNode;title:string}) {
  const [zoom,Z]=useState(100),[expanded,X]=useState(false);
  const box=useRef<HTMLDivElement>(null), toggle=useRef<HTMLButtonElement>(null);
  useEffect(()=>{
    if(!expanded)return;
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){e.stopPropagation(); X(false);toggle.current?.focus();}
    };
    document.addEventListener('keydown',key,true);
    return ()=>document.removeEventListener('keydown',key,true);
  },[expanded]);
  function scale(next:number) {
    const viewport=box.current!;
    const center=(viewport.scrollLeft+viewport.clientWidth/2)/zoom;
    const top=viewport.scrollTop/zoom;
    Z(next);
    requestAnimationFrame(()=>{
      viewport.scrollLeft=center*next-viewport.clientWidth/2;
      viewport.scrollTop=top*next;
    });
  }
  return <section className={'diagram'+(expanded?' diagram-large':'')}>
    <div className="diagram-tools">
      <b>{title}</b>
      <button aria-label="缩小图纸" disabled={zoom<=100} onClick={()=>scale(zoom-25)}>−</button>
      <button title="适应宽度" onClick={()=>scale(100)}>{zoom===100?'适宽':zoom+'%'}</button>
      <button aria-label="放大图纸" disabled={zoom>=300} onClick={()=>scale(zoom+25)}>＋</button>
      <button ref={toggle} onClick={()=>X(!expanded)} aria-pressed={expanded}>{expanded?'退出大图 Esc':'放大查看 ⛶'}</button>
    </div>
    <div className="diagram-view" tabIndex={0} ref={box} role="region" aria-label={title}>
      <div style={{width:zoom+'%'}}>{children}</div>
    </div>
  </section>;
}
