import { useId, useState } from "react";

type Datum = { key:string; value:number };
type Props = {
  rows:Datum[];
  selected?:string;
  select:(day:string)=>void;
  label:string;
  unit:string;
};

// Keep empty calendar buckets as gaps, including inside the filled area.
export function SignalPlot({rows,selected,select,label,unit}:Props) {
  const fill = useId();
  const [cursor,setCursor] = useState<number>();
  const peak = rows.reduce((i,p,k)=>p.value>rows[i]!.value?k:i,0);
  const pinned = rows.findIndex(row=>row.key===selected);
  const focus = cursor !== undefined && rows[cursor] ? cursor : pinned<0 ? peak : pinned;
  const point = rows[focus]!;
  const high = rows[peak]!.value;
  const base = 10**Math.floor(Math.log10(Math.max(1,high/4)));
  const step = Math.max(1,Math.ceil(high/4/base)*base);
  const x = (i:number)=>rows.length===1 ? 500 : 1000*i/(rows.length-1);
  const y = (v:number)=>200-200*v/(4*step);
  const runs:number[][]=[];
  rows.forEach((row,i)=>{
    if(!row.value) return;
    if(!rows[i-1]?.value) runs.push([]);
    runs.at(-1)!.push(i);
  });
  const pick = (el:HTMLElement,left:number)=>{
    const box=el.getBoundingClientRect();
    return Math.round(Math.max(0,Math.min(1,(left-box.left)/box.width))*(rows.length-1));
  };
  const ticks = Array.from(new Set(Array.from({length:7},(_,i)=>Math.round(i*(rows.length-1)/6))));
  return <div className="signal">
    <div className="signal-readout">
      <span>{cursor!==undefined?"查看":pinned>=0?"已选":"单日峰值"}</span>
      <b>{point.key}</b>
      <b>{point.value ? point.value.toLocaleString()+" "+unit : "无收录"}</b>
      {selected && <button onClick={()=>select(selected)}>清除选日 ×</button>}
    </div>
    <div className="signal-area" role="slider" tabIndex={0} aria-label={label+"，方向键查看，回车选日"}
      aria-valuemin={0} aria-valuemax={rows.length-1} aria-valuenow={focus}
      aria-valuetext={point.key+" · "+point.value+unit}
      onPointerMove={e=>setCursor(pick(e.currentTarget,e.clientX))}
      onPointerLeave={()=>setCursor(undefined)} onBlur={()=>setCursor(undefined)}
      onClick={e=>select(rows[pick(e.currentTarget,e.clientX)]!.key)}
      onKeyDown={e=>{
        if(e.key==="ArrowRight"||e.key==="ArrowLeft"){
          e.preventDefault();
          setCursor(Math.min(rows.length-1,Math.max(0,focus+(e.key==="ArrowRight"?1:-1))));
        }
        if(e.key==="Enter"||e.key===" "){e.preventDefault();select(point.key)}
      }}>
      {[0,1,2,3,4].map(n=><span key={n} className="signal-rule" style={{bottom:n*25+"%"}}><i>{(n*step).toLocaleString()}</i></span>)}
      <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="currentColor" stopOpacity=".36"/><stop offset="1" stopColor="currentColor" stopOpacity=".015"/>
        </linearGradient></defs>
        {runs.map(run=>{
          const start=run[0]!, end=run.at(-1)!;
          const line="M"+run.map(i=>x(i)+","+y(rows[i]!.value)).join(" L");
          return <g key={start}>
            <path d={line+" V200 H"+x(start)+" Z"} fill={"url(#"+fill+")"}/>
            {start===end ? <path d={line+" v0.1"} stroke="currentColor" strokeWidth="5" strokeLinecap="round" vectorEffect="non-scaling-stroke"/> :
              <path d={line} fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke"/>}
          </g>;
        })}
      </svg>
      <span className="signal-hair" style={{left:x(focus)/10+"%"}}/>
      {point.value>0 && <span className="signal-dot" style={{left:x(focus)/10+"%",top:y(point.value)/2+"%"}}/>}
      {ticks.map((i,k)=><span className="signal-date" data-minor={k%2===1 && k!==ticks.length-1} key={i} style={{left:x(i)/10+"%",transform:k===0?"none":k===ticks.length-1?"translateX(-100%)":"translateX(-50%)"}}>{rows[i]!.key.slice(5).replace("-","/")}</span>)}
    </div>
  </div>;
}
