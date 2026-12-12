// watcher.ts — the tower's clock: measure, judge, and raise ONE alert per new fault.
//
// Every cycle (HIMINBJORG_CYCLE_SECONDS, 60) it reads the register, measures what this machine runs, reads its own
// health, and every fifth cycle the Cloudflare tunnels (that read asks Cloudflare's API). It keeps the newest
// reading for the doors and the page.
//
// The alert law: a fault that is NEW sends one line through Ymir's alarm road (bin/notify/send.sh, source `ward`,
// a stable key per fault). It is not sent again while the fault stands; when it clears and returns, it is new again.
// A gauge (disk, memory, swap) carries a STEP: it rings again while it stands only when it crosses a higher stated
// step, and it holds its alarm until it falls clearly below its line (server/host.ts). Its key never carries the
// moving number, so 95 %, 96 %, 97 % and 98 % are one alarm, not four.
// No alert is ever sent from a test (bun test sets NODE_ENV=test), when HIMINBJORG_ALERTS=0, or where Ymir is not
// installed. The tower sends words; it never restarts what it watches.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { readRegister, rowsForThisMachine } from './register';
import { whoAmI, type Self } from './self';
import { gatherFacts, judgeService, unregisteredContainers, isFault, type Service } from './probe';
import { listTunnels, readConfigs, judgeTunnels, type Tunnel } from './tunnels';
import { readHost, hostFaults, type Host } from './host';
import { readSwitches, offHosts } from './switches';

export type Reading = {
  at: string; self: Self | null; services: Service[] | null; servicesWhy: string; skipped: number; elsewhere: number;
  tunnels: Tunnel[] | null; tunnelsWhy: string; host: Host | null;
  faults: Fault[];
};

/** A fault. `step` is a gauge's stated step and `first` its lowest (both absent for a service or a tunnel);
 *  `notifyKey` is the alarm road's key when it differs from `key` (a gauge over a higher step). No key ever carries a
 *  moving number. */
export type Fault = { key: string; text: string; step?: number; first?: number; notifyKey?: string };
/** What has already rung: each standing fault's key, and the highest step it rang at (0 for a service or a tunnel). */
export type Held = Map<string, number>;

export function faultsOf(services: Service[] | null, tunnels: Tunnel[] | null, host: Host | null, held: Held = new Map()): Fault[] {
  const out: Fault[] = [];
  for (const s of services ?? []) {
    if (isFault(s) && s.expected !== 'unregistered') out.push({ key: `service.${s.name}`, text: `${s.name} is ${s.state}${s.lastError ? ` — ${s.lastError}` : ''}` });
  }
  for (const t of tunnels ?? []) {
    // A tunnel with no config here and no connection is someone else's or long dead: listed, never an alarm.
    // A tunnel the operator switched off is shown, never an alarm (Ymir's plan 404).
    if (t.configured && t.verdict !== 'live' && !t.offWhy) out.push({ key: `tunnel.${t.name}`, text: `tunnel ${t.name}: ${t.verdict}` });
  }
  if (host) out.push(...hostFaults(host, Object.fromEntries(held)));
  return out;
}

/** Which faults must ring, and what to remember. A fault rings when it is new, or when a gauge crossed a higher
 *  stated step than the one it already rang at. Pure, so the law can be tested. */
export function newFaults(prev: Held | Set<string>, now: Fault[]): { fresh: Fault[]; remember: Held } {
  const was: Held = prev instanceof Map ? prev : new Map([...prev].map((k) => [k, 0]));
  // A gauge remembered at 0 (the older memory, a list of keys) rang at its first step.
  const rung = (f: Fault) => Math.max(was.get(f.key) ?? 0, f.first ?? 0);
  const fresh = now.filter((f) => !was.has(f.key) || (f.step ?? 0) > rung(f));
  const remember: Held = new Map(now.map((f) => [f.key, Math.max(f.step ?? 0, was.get(f.key) ?? 0)]));
  return { fresh, remember };
}

/** The remembered faults, read back: today's `{key: step}`, or the older list of keys (each at step 0). */
export function readHeld(text: string): Held {
  try {
    const doc = JSON.parse(text);
    if (Array.isArray(doc)) return new Map(doc.filter((k) => typeof k === 'string').map((k) => [k, 0]));
    if (doc && typeof doc === 'object') {
      return new Map(Object.entries(doc).filter(([, v]) => typeof v === 'number').map(([k, v]) => [k, v as number]));
    }
  } catch { /* an unreadable memory is an empty one: at worst one alarm rings again */ }
  return new Map();
}

function stateDir() {
  const d = process.env.YMIR_APP_STATE_DIR || join(process.env.XDG_STATE_HOME || join(process.env.HOME || '', '.local/state'), 'himinbjorg');
  mkdirSync(d, { recursive: true });
  return d;
}

function ymirRoot(): string {
  for (const c of [process.env.YMIR_RUNTIME_DIR, join(process.env.HOME || '', 'ymir-runtime')]) {
    if (c && existsSync(join(c, 'bin/notify/send.sh'))) return c;
  }
  return '';
}

function alertsAllowed(): boolean {
  return process.env.NODE_ENV !== 'test' && process.env.HIMINBJORG_ALERTS !== '0' && Boolean(ymirRoot());
}

function sendAlert(f: Fault): void {
  const send = join(ymirRoot(), 'bin/notify/send.sh');
  spawnSync('bash', [send, '--source', 'ward', '--severity', 'HIGH', '--key', `himinbjorg.${f.notifyKey ?? f.key}`,
    '--message', `Himinbjörg: ${f.text}`], { encoding: 'utf8', timeout: 30_000 });
}

export class Watcher {
  latest: Reading = { at: '', self: null, services: null, servicesWhy: 'not measured yet', skipped: 0, elsewhere: 0, tunnels: null,
                      tunnelsWhy: 'not measured yet', host: null, faults: [] };
  private cycle = 0;
  private known: Held;
  private memory: string;
  private self: Self;

  constructor(private home: string) {
    this.memory = join(stateDir(), 'faults.json');
    this.self = whoAmI(home, ymirRoot());
    let text = '';
    try { text = readFileSync(this.memory, 'utf8'); } catch { /* the first cycle on this seat */ }
    this.known = readHeld(text);
  }

  measure(): Reading {
    const reg = readRegister(this.home);
    const off = readSwitches(this.home);
    if (reg) offHosts(off, reg.rows);
    let services: Service[] | null = null;
    let servicesWhy = '';
    let ports = new Set<number>();
    let elsewhere = 0;
    if (!reg) {
      servicesWhy = 'this machine keeps no services register ($YMIR_HOME/config/services.yaml)';
    } else {
      const { here, elsewhere: away } = rowsForThisMachine(reg.rows, this.self);
      elsewhere = away;
      const facts = { ...gatherFacts(here), off };
      ports = facts.ports;
      // A container the register does not name is this machine's own, whichever role it has.
      services = [...here.map((r) => judgeService(r, facts)), ...unregisteredContainers(reg.rows, facts)];
    }
    let tunnels = this.latest.tunnels;
    let tunnelsWhy = this.latest.tunnelsWhy;
    if (this.cycle % 5 === 0) {
      const { listed, why } = listTunnels();
      tunnels = listed ? judgeTunnels(listed, readConfigs(), ports.size ? ports : gatherFacts([]).ports, off) : null;
      tunnelsWhy = why;
    }
    this.cycle++;
    const host = readHost();
    const faults = faultsOf(services, tunnels, host, this.known);
    this.latest = { at: new Date().toISOString(), self: this.self, services, servicesWhy, skipped: reg?.skipped ?? 0, elsewhere,
                    tunnels, tunnelsWhy, host, faults };
    const { fresh, remember } = newFaults(this.known, faults);
    if (alertsAllowed()) for (const f of fresh) sendAlert(f);
    this.known = remember;
    try { writeFileSync(this.memory, JSON.stringify(Object.fromEntries(remember))); } catch { /* memory is a courtesy */ }
    return this.latest;
  }

  start(seconds = Number(process.env.HIMINBJORG_CYCLE_SECONDS || 60)): void {
    const tick = () => { try { this.measure(); } catch (e) { console.error('[himinbjorg] a cycle failed:', (e as Error).message); } };
    setTimeout(tick, 200);            // after the server has bound its port, so the page answers at once
    setInterval(tick, Math.max(10, seconds) * 1000);
  }
}
