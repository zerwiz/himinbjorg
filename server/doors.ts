// doors.ts — what the tower publishes for Valaskjálf, in the hall's own JSON door shape:
//   {"number": 3, "unit": "…", "rows": [{"text": "…", "meta": "…", "tone": "red", "act": {"type": "door", "id": "…"}}]}
// (Gimlé's apps/valaskjalf/doors.py `json_door`). The hall redacts every row again on the way in, so an address
// that reaches it is never drawn; the tower's own page is where a public address is shown.
//
// A reading the tower could not take is never a zero: the door answers 503 with the reason, which the hall draws
// as DOWN with that reason.
import type { Reading } from './watcher';
import { gaugeLaw, type Gauge, type GaugeName } from './host';
import { trendWords, humanSpan, type MemoryReading } from './memory';

type Row = { text: string; meta: string; tone: '' | 'bronze' | 'amber' | 'red'; act?: Record<string, unknown> };
export type Door = { number: number; unit: string; rows: Row[]; counts?: Record<string, number> };
export class NotRead extends Error {}

const gib = (b: number | null) => (b === null ? '' : b >= 1 << 30 ? `${(b / (1 << 30)).toFixed(1)} GiB` : `${Math.round(b / (1 << 20))} MiB`);
const gauge = (g: Gauge | null) => (g ? `${g.pct}% · ${gib(g.used)} of ${gib(g.total)}` : 'unread');

export function servicesDoor(r: Reading): Door {
  if (!r.services) throw new NotRead(r.servicesWhy || 'not measured yet');
  const order: Record<string, number> = { failed: 0, down: 1, restarting: 2, unmeasured: 3, up: 4, off: 5 };
  const rows: Row[] = [...r.services].sort((a, b) => order[a.state] - order[b.state] || a.group.localeCompare(b.group) || a.name.localeCompare(b.name))
    .map((s) => ({
      text: `${s.name} — ${s.state}`,
      meta: [s.group, s.offWhy, s.since && `since ${s.since}`, s.memory !== null && gib(s.memory), s.lastError].filter(Boolean).join(' · '),
      tone: s.state === 'failed' || s.state === 'down' ? 'red' : s.state === 'restarting' ? 'amber' : s.state === 'unmeasured' ? 'amber' : '',
      act: { type: 'door', id: s.name },
    }));
  const counts: Record<string, number> = {};
  for (const s of r.services) counts[s.state] = (counts[s.state] ?? 0) + 1;
  const bad = (counts.down ?? 0) + (counts.failed ?? 0) + (counts.restarting ?? 0);
  const away = r.elsewhere ? ` · ${r.elsewhere} more measured on their own machine` : '';
  return { number: bad, unit: `of ${r.services.length} services not running${away}`, rows, counts };
}

export function tunnelsDoor(r: Reading): Door {
  if (!r.tunnels) throw new NotRead(r.tunnelsWhy || 'not measured yet');
  const rows: Row[] = r.tunnels.map((t) => {
    const dark = t.behind.filter((b) => b.answers === false).map((b) => b.hostname);
    return {
      text: `tunnel ${t.name} — ${t.verdict}`,
      meta: [`${t.connections} connection${t.connections === 1 ? '' : 's'}`, `${t.hostnames.length} hostname${t.hostnames.length === 1 ? '' : 's'}`,
             dark.length ? `nothing behind ${dark.length}` : '', t.configured ? '' : 'no config on this machine', t.offWhy].filter(Boolean).join(' · '),
      // This machine's tunnels are judged; another machine's are shown, quiet when connected, amber when dead.
      // Switched off or retired on purpose is shown and never coloured (Ymir's plan 404).
      tone: t.offWhy ? '' : t.configured ? (t.verdict === 'live' ? '' : 'red') : (t.connected ? '' : 'amber'),
      act: { type: 'door', id: `tunnel:${t.name}` },
    };
  });
  const mine = r.tunnels.filter((t) => t.configured);
  const bad = mine.filter((t) => t.verdict !== 'live' && !t.offWhy).length;
  const dead = r.tunnels.filter((t) => !t.configured && !t.connected && !t.offWhy).length;
  const offN = r.tunnels.filter((t) => t.offWhy).length;
  rows.sort((a, b) => ({ red: 0, amber: 1, bronze: 2, '': 3 }[a.tone] - { red: 0, amber: 1, bronze: 2, '': 3 }[b.tone]));
  return { number: bad, unit: `of ${mine.length} tunnels on this machine dead or empty · ${dead} with no connection anywhere${offN ? ` · ${offN} switched off` : ''}`, rows };
}

export function hostDoor(r: Reading): Door {
  if (!r.host) throw new NotRead('not measured yet');
  const h = r.host;
  // Red is the alarm itself (the watcher's fault, held until it clears), so the hall and the alarm road never
  // disagree; amber is within ten points of the gauge's first step.
  const law = gaugeLaw();
  const held = (name: GaugeName) => r.faults.find((f) => f.key === `host.${name}`);
  const tone = (g: Gauge | null, name: GaugeName): Row['tone'] =>
    (held(name) ? 'red' : g && g.pct >= (law[name][0] ?? 100) - 10 ? 'amber' : '');
  const meta = (g: Gauge | null, name: GaugeName) => [gauge(g), held(name) && `in alarm over the ${held(name)!.step}% step`].filter(Boolean).join(' · ');
  const rows: Row[] = [
    { text: `disk ${h.disk ? `${h.disk.pct}%` : 'unread'}`, meta: meta(h.disk, 'disk'), tone: tone(h.disk, 'disk') },
    { text: `memory ${h.memory ? `${h.memory.pct}%` : 'unread'}`, meta: meta(h.memory, 'memory'), tone: tone(h.memory, 'memory') },
    { text: `swap ${h.swap ? `${h.swap.pct}%` : 'none'}`, meta: meta(h.swap, 'swap'), tone: tone(h.swap, 'swap') },
    ...h.gpus.map((g) => ({ text: `GPU ${g.memory.pct}% memory · ${g.util}% busy`, meta: `${g.name} · ${gauge(g.memory)}`, tone: '' as const })),
  ];
  return { number: rows.filter((x) => x.tone === 'red').length, unit: 'host gauges in alarm', rows };
}

// ── memory (Ymir's plan 409 §4.5: one collector) ────────────────────────────────────────────────────────────────
// Read from box-watch's ledger (server/memory.ts), never sampled here. Per seat: the top programs by memory plus swap,
// each with its trend; box-watch's red signals first. A signal box-watch keeps quiet because the operator switched the
// service off is shown, never red (plan 404). The tower does not ring these: box-watch already rang each one once.
export function memoryDoor(m: MemoryReading): Door {
  if (!m.view) throw new NotRead(m.why || 'unmeasured');
  const rows: Row[] = [];
  for (const seat of m.view.seats) {
    const age = seat.ageSeconds < 120 ? 'just now' : `${humanSpan(seat.ageSeconds)} ago`;
    rows.push({
      text: `${seat.host || 'this seat'} — ${seat.count} program${seat.count === 1 ? '' : 's'} measured`,
      meta: [`last sample ${age}`, seat.stale && 'stale: box-watch has not sampled lately'].filter(Boolean).join(' · '),
      tone: seat.stale ? 'amber' : 'bronze',
    });
    for (const p of seat.top) {
      rows.push({
        text: `${p.name} — ${p.mb} MB`,
        meta: [p.kind, p.n > 1 && `${p.n} processes`, p.swapMb && `${p.swapMb} MB in swap`, trendWords(p),
               p.cpuPct !== null && `${p.cpuPct}% of a core`, p.off && 'switched off', p.signal].filter(Boolean).join(' · '),
        tone: p.signal && !p.off ? 'red' : '',
        act: { type: 'door', id: `memory:${seat.host}:${p.key}` },
      });
    }
  }
  for (const s of m.view.off) rows.push({ text: `off — ${s.line}`, meta: 'switched off by the operator: shown, never an alarm', tone: '' });
  const red = m.view.red.length;
  return { number: red, unit: `memory signal${red === 1 ? '' : 's'} in red on ${m.view.seats.length} seat${m.view.seats.length === 1 ? '' : 's'} (box-watch's ledger)`,
           rows, counts: { red, off: m.view.off.length, seats: m.view.seats.length } };
}
