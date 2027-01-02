// 内网平台的接入位。配了地址就把它整页嵌进来并接上消息协议；没配就把怎么接写清楚，照着做就能接。
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { PROTOCOL, connect, embedOf, embedsVersion, loadEmbeds, normalize, saveEmbeds, subscribeEmbeds, type EmbedContext } from '../../platform/bridge.ts';
import { STAGE, type StageId } from '../../platform/stages.ts';
import { risks } from '../../platform/risks.ts';
import { benefit, get as getDesign, useDesign } from '../../platform/design.ts';
import { go } from '../../platform/route.ts';
import { layoutNow } from '../shell/scene-switch.ts';
import { toast } from '../shared/toast.ts';
import type { GenId } from '../../remap/aidc-scenario.ts';

const contextOf = (gen: GenId): EmbedContext => {
  const d = getDesign(), b = benefit(d);
  return {
    gen, layout: layoutNow(),
    risks: risks(gen, 10).map((r) => ({ id: r.id, name: r.name, hours: +r.hours.toFixed(4) })),
    target: { facilityHours: d.targetHours, availability: b.availability },
    design: { mechOff: d.mechOff, measures: d.measures },
  };
};

const SPEC = (stage: StageId) => `// 宿主 → 内网页面（握手；上下文变了再推一次）
{ "p": "${PROTOCOL}", "type": "hello" | "context", "stage": "${stage}",
  "context": {
    "gen": "gen1|gen2", "layout": "wuhu|pod",
    "risks":  [ { "id": "sn-cbu", "name": "CBU（超级电容）", "hours": 0.3534 } ],
    "target": { "facilityHours": 2.628, "availability": 0.99968 },
    "design": { "measures": ["fac-leak-guard"], "mechOff": [] } } }

// 内网页面 → 宿主
{ "p": "${PROTOCOL}", "type": "ready", "name": "内网${STAGE[stage].name}平台", "version": "1.0" }
{ "p": "${PROTOCOL}", "type": "feedback", "items": [
    { "to": "analyze", "kind": "rate", "title": "…", "detail": "…",
      "target": { "kind": "mode", "id": "CBU", "name": "…" },
      "change": { "field": "更换前寿命（年）", "was": "12", "now": "8" } } ] }
{ "p": "${PROTOCOL}", "type": "navigate", "stage": "analyze", "anchor": "weak" }

// kind：defect 设计有错 / gap 收益不够 / fail 评测没过
//       rate 取值要改 / mode 要补故障 / scenario 要还原场景`;

/** 这一环有没有接内网平台（页签上的小绿点用）。 */
export function useEmbed(stage: StageId) {
  const v = useSyncExternalStore(subscribeEmbeds, embedsVersion, embedsVersion);
  return useMemo(() => embedOf(stage), [stage, v]);
}

export function EmbedSlot({ stage, gen }: { stage: StageId; gen: GenId }) {
  const cfg = useEmbed(stage), design = useDesign();
  const [url, setUrl] = useState('');
  const [peer, setPeer] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null), link = useRef<ReturnType<typeof connect> | null>(null);

  useEffect(() => {
    const f = frame.current; if (!f || !cfg) return;
    setPeer(null);
    const c = connect(f, cfg, () => contextOf(gen), {
      onReady: (name, v) => setPeer(`${name} ${v}`),
      onNavigate: (st, anchor) => go({ view: 'stage', stage: st, rest: anchor ? [anchor] : [] }),
    });
    link.current = c;
    return () => { c.dispose(); link.current = null; };
  }, [cfg?.url, cfg?.origin, gen]);
  // 设计方案变了（措施、目标）就把上下文再推一次
  useEffect(() => { link.current?.send(); }, [design]);

  const save = () => {
    const next = normalize({ stage, url: url.trim(), title: `内网${STAGE[stage].name}平台` });
    if (!next) { toast('地址要写完整，以 http:// 或 https:// 开头'); return; }
    saveEmbeds([...loadEmbeds().filter((e) => e.stage !== stage), next]);
  };
  const clear = () => saveEmbeds(loadEmbeds().filter((e) => e.stage !== stage));

  if (cfg) return (
    <div className="st-embed">
      <div className="st-embed-bar">
        <i className={peer ? 'on' : ''} />
        <b>{cfg.title}</b>
        <span>{peer ? `已握手 · ${peer}` : '已嵌入 · 对方没有回握手消息（按普通页面使用，回馈在本平台手工录）'}</span>
        <span className="grow" />
        <span title={`只接受 ${cfg.origin} 发来的消息`}>{cfg.origin}</span>
        {cfg.from === 'local' ? <button onClick={clear}>取消接入</button> : <span title="站点 config/embeds.json 里统一配的">站点配置</span>}
      </div>
      <iframe ref={frame} src={cfg.url} title={cfg.title} sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads" referrerPolicy="no-referrer" />
    </div>
  );

  return (
    <div className="st-page">
      <div className="st-slot">
        <div className="st-panel">
          <h3>接入内网的{STAGE[stage].name}平台</h3>
          <p>这一环的完整能力在内网。把内网页面的地址填进来，它会整页嵌在这个页签里；实现右边的消息协议后，两边的回馈条目和上下文自动互通。</p>
          <div className="row">
            <input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') save(); }} placeholder="https://内网地址/…" />
            <button className="primary" onClick={save}>接入</button>
          </div>
          <h4>三种接法</h4>
          <ol>
            <li><b>页面上填</b>：就是上面这个框，只对本机浏览器生效。</li>
            <li><b>站点统一配</b>：部署时在站点根目录放 <code>config/embeds.json</code>（样例见 <code>public/config/embeds.example.json</code>），所有人打开都已接好。</li>
            <li><b>数据接入</b>：只换故障模式、故障率、机制这些数，不嵌页面——在启动时调 <code>register()</code> 往数据源上叠一层（<code>src/platform/source.ts</code>）。</li>
          </ol>
          <p className="st-hint">宿主只接受所配地址那个 origin 发来的消息，postMessage 的 targetOrigin 也是它，不用 "*"。对方不实现协议也能嵌，只是不联动。</p>
        </div>
        <pre>{SPEC(stage)}</pre>
      </div>
    </div>
  );
}
