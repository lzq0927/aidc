// 内网平台的接入位。配了地址就把它嵌进来并接上消息协议；没配就把契约摆在这里，照着实现就能接。
import { useEffect, useRef, useState } from 'react';
import { PROTOCOL, connect, embedOf, loadEmbeds, saveEmbeds, type Embed as Cfg, type EmbedContext } from '../../platform/bridge.ts';
import { STAGE, type StageId } from '../../platform/stages.ts';
import { risks } from '../../platform/risks.ts';
import { benefit, get as getDesign } from '../../platform/design.ts';
import type { GenId } from '../../remap/aidc-scenario.ts';

const contextOf = (gen: GenId): EmbedContext => {
  const d = getDesign(), b = benefit(d);
  return {
    gen, layout: (() => { try { return localStorage.getItem('aidc.layout') || 'wuhu'; } catch { return 'wuhu'; } })(),
    risks: risks(gen, 10).map((r) => ({ id: r.id, name: r.name, hours: +r.hours.toFixed(4) })),
    target: { facilityHours: d.targetHours, availability: b.availability },
    design: { mechOff: [], measures: d.measures },
  };
};

const SPEC = (stage: StageId) => `// 宿主 → 被嵌入的页面（握手，以及上下文有变化时再推一次）
{ "p": "${PROTOCOL}", "type": "hello" | "context", "stage": "${stage}",
  "context": { "gen": "gen1|gen2", "layout": "wuhu|pod",
               "risks": [ { "id": "sn-cbu", "name": "CBU（超级电容）", "hours": 0.3534 } ],
               "target": { "facilityHours": 2.628, "availability": 0.99968 },
               "design": { "measures": ["fac-leak-guard"], "mechOff": [] } } }

// 被嵌入的页面 → 宿主
{ "p": "${PROTOCOL}", "type": "ready", "name": "内网可靠性${STAGE[stage].name.replace('可靠性', '')}平台", "version": "1.0" }
{ "p": "${PROTOCOL}", "type": "feedback", "items": [
    { "to": "analyze", "kind": "rate", "title": "…", "detail": "…",
      "target": { "kind": "mode", "id": "CBU", "name": "…" },
      "change": { "field": "更换前寿命（年）", "was": "12", "now": "8" } } ] }
{ "p": "${PROTOCOL}", "type": "navigate", "stage": "analyze", "anchor": "weak" }
{ "p": "${PROTOCOL}", "type": "height", "px": 1400 }

// kind 可取：defect 设计有错 / gap 收益不够 / fail 评测没过 / rate 取值要改 / mode 要补故障 / scenario 要还原场景
// 宿主只接受配置里那个 origin 发来的消息；postMessage 的 targetOrigin 也是它，不用 "*"。`;

export function EmbedSlot({ stage, gen }: { stage: StageId; gen: GenId }) {
  const [cfg, setCfg] = useState<Cfg | undefined>(() => embedOf(stage));
  const [url, setUrl] = useState('');
  const [peer, setPeer] = useState<string | null>(null);
  const frame = useRef<HTMLIFrameElement>(null);

  useEffect(() => {
    const f = frame.current; if (!f || !cfg) return;
    const c = connect(f, cfg, () => contextOf(gen), { onReady: (name, v) => setPeer(`${name} ${v}`) });
    return () => c.dispose();
  }, [cfg, gen]);

  const save = () => {
    const u = url.trim(); if (!u) return;
    let origin = ''; try { origin = new URL(u).origin; } catch { alert('地址填完整，带 http:// 或 https://'); return; }
    const next: Cfg = { stage, url: u, origin, title: `内网${STAGE[stage].name}平台` };
    saveEmbeds([...loadEmbeds().filter((e) => e.stage !== stage), next]);
    setCfg(next);
  };
  const clear = () => { saveEmbeds(loadEmbeds().filter((e) => e.stage !== stage)); setCfg(undefined); setPeer(null); };

  if (cfg) return (
    <div className="st-embed">
      <h4>已接入：{cfg.title}</h4>
      <p className="hint">地址 {cfg.url}（只接受 {cfg.origin} 发来的消息）。{peer ? `对方已握手：${peer}。` : '对方还没有回握手消息，可能没实现这个协议——作为普通页面嵌着也能用，回馈靠这边手工录。'}
        <button className="link" style={{ marginLeft: 8 }} onClick={clear}>取消接入</button></p>
      <iframe ref={frame} src={cfg.url} title={cfg.title} sandbox="allow-scripts allow-same-origin allow-forms allow-popups" />
    </div>
  );

  return (
    <div className="st-embed">
      <h4>接入内网平台</h4>
      <p className="hint">
        这一环的完整能力在内网。把内网页面的地址填进来就能嵌在这里；要让两边联动（回馈条目互通、上下文同步），照下面的消息协议实现即可。
        也可以在站点根目录放 <code>config/embeds.json</code> 统一配，省得每个人自己填。
      </p>
      <div className="row">
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://内网地址/…" />
        <button onClick={save}>接入</button>
      </div>
      <pre>{SPEC(stage)}</pre>
    </div>
  );
}
