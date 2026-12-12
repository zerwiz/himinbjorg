// switches.ts — what the operator switched off, or retired, is off: never red, never an alarm (Ymir's plan 404,
// "the operator's switch is the truth").
//
// Three sources say a thing is off on purpose, and the tower believes each of them:
//   1. the register: `expect: off | retired | moved | removed | disabled` on the service's line ($YMIR_HOME/config/services.yaml);
//   2. the desk: <home>/state/desk-switches.json, written on every Start/Stop — read exactly as Ymir's box-watch reads it
//      (bin/ward/box_ledger.py `switched_off`): {"services": [{"service", "state", "by", "at"}]}, a {name: state} map, or
//      a list; a state of off, stopped, disabled or inactive is off;
//   3. this seat: HIMINBJORG_OFF, a space-separated list of names (a service, or `tunnel:<name>` for a tunnel).
// And one the unit says of itself: a unit that exited 78 (EX_CONFIG) says "not enabled on this machine" (Ymir's
// RULES/25: a door a machine does not run is a clean skip, never a failure).
//
// What is off is still shown, with the reason, so nothing is hidden. Only red and the alarm are withheld.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** The register's words for "not meant to run". */
export const OFF_EXPECT = new Set(['off', 'retired', 'moved', 'removed', 'disabled']);
const OFF_STATES = new Set(['off', 'stopped', 'disabled', 'inactive']);
/** EX_CONFIG: the house's exit for "this machine does not run this". */
export const NOT_HERE_EXIT = 78;

/** name → why it is off. A service name is matched with and without `.service`. */
export type Switches = Map<string, string>;

export function parseDeskSwitches(text: string): Switches {
  const out: Switches = new Map();
  let doc: unknown;
  try { doc = JSON.parse(text || '{}'); } catch { return out; }
  const rows = doc && typeof doc === 'object' && !Array.isArray(doc) && 'services' in doc ? (doc as { services: unknown }).services : doc;
  const items: Array<[unknown, unknown]> = Array.isArray(rows)
    ? rows.filter((r) => r && typeof r === 'object').map((r) => [(r as Record<string, unknown>).service, r])
    : rows && typeof rows === 'object' ? Object.entries(rows) : [];
  for (const [name, row] of items) {
    const r = row && typeof row === 'object' ? (row as Record<string, unknown>) : null;
    const state = r ? r.state : row;
    if (!name || !OFF_STATES.has(String(state).toLowerCase())) continue;
    const by = r && r.by ? ` by ${String(r.by)}` : '';
    out.set(String(name), `switched off at the desk${by}`);
  }
  return out;
}

export function readSwitches(home: string, env: Record<string, string | undefined> = process.env): Switches {
  let text = '';
  try { text = home ? readFileSync(join(home, 'state', 'desk-switches.json'), 'utf8') : ''; } catch { /* no desk here */ }
  const out = parseDeskSwitches(text);
  for (const name of (env.HIMINBJORG_OFF ?? '').split(/\s+/).filter(Boolean)) {
    if (!out.has(name)) out.set(name, 'switched off on this seat (HIMINBJORG_OFF)');
  }
  return out;
}

export function switchedOff(sw: Switches | undefined, ...names: string[]): string {
  if (!sw) return '';
  for (const n of names.filter(Boolean)) {
    const bare = n.replace(/\.service$/, '');
    const hit = sw.get(n) ?? sw.get(bare) ?? sw.get(`${bare}.service`);
    if (hit) return hit;
  }
  return '';
}

/** Add `host:<hostname>` for every public hostname of a register row that is off (by its line or by a switch), so a
 *  tunnel that serves only off things is off too. Returns the same map. */
export function offHosts(sw: Switches, rows: Array<{ name: string; host: string; expect: string; unit?: string; container?: string }>): Switches {
  const hosts = (r: { host: string }) => (r.host ?? '').split(/[\s,]+/).filter((x) => x.includes('.'));
  const why = (r: (typeof rows)[number]) => expectedOff(r.expect) || switchedOff(sw, r.name, r.unit ?? '', r.container ?? '');
  // A hostname any row still expects on is never off, however many off rows share it.
  const stillOn = new Set(rows.filter((r) => !why(r)).flatMap(hosts));
  for (const r of rows) {
    const w = why(r);
    for (const h of hosts(r)) if (w && !stillOn.has(h) && !sw.has(`host:${h}`)) sw.set(`host:${h}`, `${r.name} — ${w}`);
  }
  return sw;
}

/** Why a register row is off by its own line, or ''. */
export function expectedOff(expect: string): string {
  const e = expect.toLowerCase();
  if (!OFF_EXPECT.has(e)) return '';
  return e === 'off' ? 'expected off in the register' : `${e} in the register`;
}
