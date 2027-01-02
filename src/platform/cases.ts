import { MECH, type GenId } from '../data/catalog.ts';
import { risks, type Risk } from './risks.ts';
export interface Case { key: string; risk: Risk; modeId: string; label: string; kind: '单条故障' | '组合场景'; mechIds: string[]; degrade: string[]; note: string | null }

/**
 * 关掉哪些机制来做对比：只关"多一层冗余"那类（protect / recover / detect）。
 * 降级保护那类（contain，例如过温降频）不默认关——关掉它不是"少了一层保护"，是"不降载硬扛"，
 * 跑出来会看着影响更小（没降频所以 SLA 不掉），比较的口径就错了。这类单列出来，要关得自己勾。
 */
const splitMechs = (r: Risk) => {
  const t = r.mechs.filter((m) => m.toggle);
  return { off: t.filter((m) => m.cls !== 'contain').map((m) => m.id), degrade: t.filter((m) => m.cls === 'contain').map((m) => m.id) };
};

export function casesOf(gen: GenId, disabled: string[] = []): Case[] {
  const enabled = (id: string) => MECH[id].on && !disabled.includes(id);
  const out: Case[] = [];
  const seen = new Set<string>();
  for (const r of risks(gen)) {
    const { off, degrade } = splitMechs(r);
    const add = (modeId: string, label: string, kind: Case['kind'], note: string | null) => {
      const key = `${r.id}|${modeId}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ key, risk: r, modeId, label, kind, mechIds: off.filter(enabled), degrade: degrade.filter(enabled), note });
    };
    // 先放"拿来压机制的那条"，它才是这一环真正要跑的
    if (r.drive) {
      const p = r.drive.startsWith('preset:') ? r.presets.find((x) => `preset:${x.id}` === r.drive) : null;
      const m = r.modes.find((x) => x.id === r.drive);
      add(r.drive, `${r.name}：${p?.title ?? m?.name ?? r.drive}`, r.drive.startsWith('preset:') ? '组合场景' : '单条故障', r.driveNote);
    }
    for (const m of r.modes) add(m.id, `${r.name}：${m.name}`, '单条故障', null);
    for (const p of r.presets) add(`preset:${p.id}`, `${r.name}：${p.title}`, '组合场景', null);
  }
  return out;
}


export function matchCase(cases: Case[], param?: string) {
  return cases.find(x => x.key === param) ?? cases.find(x => x.risk.id === param)
    ?? cases.find(x => x.modeId === param) ?? cases.find(x => x.risk.mechs.some(m => m.id === param));
}
