// host.ts — the machine's own health: disk, memory, swap and the GPU (plan 212 found the heart at 80 % disk with
// its swap full). Read-only: statfs, /proc/meminfo and nvidia-smi's query.
import { readFileSync, statfsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

export type Gauge = { used: number; total: number; pct: number };
export type Host = { disk: Gauge | null; memory: Gauge | null; swap: Gauge | null;
                     gpus: Array<{ name: string; memory: Gauge; util: number }>; at: string };

const gauge = (used: number, total: number): Gauge => ({ used, total, pct: total > 0 ? Math.round((used / total) * 100) : 0 });

export function parseMeminfo(text: string): { memory: Gauge | null; swap: Gauge | null } {
  const kb: Record<string, number> = {};
  for (const line of text.split('\n')) {
    const m = /^(\w+):\s+(\d+)/.exec(line);
    if (m) kb[m[1]] = Number(m[2]) * 1024;
  }
  const memory = kb.MemTotal ? gauge(kb.MemTotal - (kb.MemAvailable ?? kb.MemFree ?? 0), kb.MemTotal) : null;
  const swap = kb.SwapTotal ? gauge(kb.SwapTotal - (kb.SwapFree ?? 0), kb.SwapTotal) : null;
  return { memory, swap };
}

export function parseGpus(csv: string): Host['gpus'] {
  return csv.split('\n').filter((l) => l.trim()).map((l) => {
    const [name, used, total, util] = l.split(',').map((s) => s.trim());
    return { name, memory: gauge(Number(used) * 1024 * 1024, Number(total) * 1024 * 1024), util: Number(util) || 0 };
  });
}

export function readHost(root = process.env.HIMINBJORG_DISK_PATH || '/'): Host {
  let disk: Gauge | null = null;
  try {
    const s = statfsSync(root);
    disk = gauge((s.blocks - s.bavail) * s.bsize, s.blocks * s.bsize);
  } catch { /* an unreadable disk is said, as null, never as an empty one */ }
  let mem = { memory: null as Gauge | null, swap: null as Gauge | null };
  try { mem = parseMeminfo(readFileSync('/proc/meminfo', 'utf8')); } catch { /* not Linux */ }
  const smi = spawnSync('nvidia-smi', ['--query-gpu=name,memory.used,memory.total,utilization.gpu', '--format=csv,noheader,nounits'],
    { encoding: 'utf8', timeout: 10_000 });
  return { disk, ...mem, gpus: smi.status === 0 ? parseGpus(smi.stdout) : [], at: new Date().toISOString() };
}

// ── the gauges' alarm law (plan 404: a real failure rings once, not sixty times) ──────────────────────────────
//
// A gauge in alarm rings ONCE and then holds. It rings again only when it crosses a higher STATED step, or after it
// has cleared (fallen below its first step by the clear margin) and come back. The fault's key never carries the
// moving number: `host.swap` stands from 95 % to 98 %, so the alarm road sees one alarm, not four (measured on the
// heart, 2026-12-11: "swap 95 % / 96 % / 97 % / 98 % used", each a new line, as the gauge drifted across its line).
//
// Env (one documented default each):
//   HIMINBJORG_DISK_ALARM_PCT     the disk's first step (90)
//   HIMINBJORG_DISK_STEPS         the disk's stated steps, the first is the alarm ("<alarm> 95 99")
//   HIMINBJORG_MEMORY_STEPS       memory's stated steps ("95 99")
//   HIMINBJORG_SWAP_STEPS         swap's stated steps ("95 99")
//   HIMINBJORG_GAUGE_CLEAR_MARGIN points below the first step at which a held alarm clears (5)
export type GaugeName = 'disk' | 'memory' | 'swap';
export type HostFault = { key: string; text: string; step: number; first: number; notifyKey: string };
export type GaugeLaw = Record<GaugeName, number[]> & { clearMargin: number };

const steps = (raw: string | undefined, fallback: number[]): number[] => {
  const got = (raw ?? '').split(/[\s,]+/).map(Number).filter((n) => Number.isFinite(n) && n > 0 && n <= 100);
  return [...new Set(got.length ? got : fallback)].sort((a, b) => a - b);
};

export function gaugeLaw(env: Record<string, string | undefined> = process.env): GaugeLaw {
  const diskAlarm = Number(env.HIMINBJORG_DISK_ALARM_PCT || 90);
  const margin = Number(env.HIMINBJORG_GAUGE_CLEAR_MARGIN);
  return {
    disk: steps(env.HIMINBJORG_DISK_STEPS, [diskAlarm, 95, 99].filter((n) => n >= diskAlarm)),
    memory: steps(env.HIMINBJORG_MEMORY_STEPS, [95, 99]),
    swap: steps(env.HIMINBJORG_SWAP_STEPS, [95, 99]),
    clearMargin: Number.isFinite(margin) && margin >= 0 ? margin : 5,
  };
}

const WORD: Record<GaugeName, string> = { disk: 'disk', memory: 'memory', swap: 'swap' };
const USED: Record<GaugeName, string> = { disk: 'full', memory: 'used', swap: 'used' };

/**
 * The host's own faults, judged with what is already held. `held` maps a fault's key to the highest step it has
 * already rung at (the watcher remembers it). Pure, so the law can be tested.
 *
 *  - at or over a step: in alarm; its step is the highest step reached, or the one already held if that is higher;
 *  - under the first step but within the clear margin, and already held: still in alarm (no flapping at the line);
 *  - below that: clear, and forgotten.
 */
export function hostFaults(h: Host, held: Record<string, number> = {}, law: GaugeLaw = gaugeLaw()): HostFault[] {
  const out: HostFault[] = [];
  const gauges: Array<[GaugeName, Gauge | null]> = [['disk', h.disk], ['memory', h.memory], ['swap', h.swap && h.swap.total > 0 ? h.swap : null]];
  for (const [name, g] of gauges) {
    const ladder = law[name];
    if (!g || !ladder.length) continue;
    const key = `host.${name}`;
    const first = ladder[0];
    const reached = ladder.filter((s) => g.pct >= s).pop();
    // A key remembered without a step (the older memory, a list of keys) rang at its first step.
    const before = held[key] === undefined ? undefined : Math.max(held[key], first);
    const holding = before !== undefined && g.pct > first - law.clearMargin;
    if (reached === undefined && !holding) continue;
    const step = Math.max(reached ?? 0, before ?? 0);
    const next = ladder.find((s) => s > step);
    const text = `${WORD[name]} ${g.pct}% ${USED[name]} — over the ${step}% step`
      + (next ? `; rings again above ${next}%` : '')
      + ` or when it falls below ${first - law.clearMargin}% and returns`;
    // The notify key names the STATED step, never the moving number: one alarm per step, however the gauge drifts.
    out.push({ key, text, step, first, notifyKey: step === first ? key : `${key}.step-${step}` });
  }
  return out;
}
