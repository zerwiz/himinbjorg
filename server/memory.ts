// memory.ts — memory per seat, read from box-watch's ledger. The tower NEVER samples memory itself (one collector,
// Ymir's plan 409 §4.5): box-watch samples every house program, unit and container into
// <home>/state/ward/mem-ledger.jsonl; the tower reads what it wrote and publishes it as /doors/memory.
//
// Two files, both box-watch's, both read-only here:
//   mem-ledger.jsonl        one JSON line per program, unit and container per sample (an append-only data log).
//                           Read INCREMENTALLY: the first read takes the tail, every later read only the bytes appended
//                           since, so a file that only grows is never re-read (plan 409 §5.1's known waste). A rotated
//                           file (new inode, or shorter than where we were) is begun again from its tail.
//   mem-ledger-state.json   box-watch's judgement: the signals in red (leak, budget, idle-burn, swap-held, running-off)
//                           and those it keeps quiet because the operator switched the service off. Small; re-read
//                           only when it changes.
//
// No ledger is `unmeasured`, said with the reason, never an empty calm and never a zero.
//
// Env (one documented default each):
//   HIMINBJORG_MEM_LEDGER        the ledger (<home>/state/ward/mem-ledger.jsonl; BOX_LEDGER_DIR as box-watch reads it)
//   HIMINBJORG_MEM_TREND_HOURS   the window a trend is measured over (6, as box-watch's leak window)
//   HIMINBJORG_MEM_TAIL_BYTES    how much of the ledger the first read takes (4 MiB, several hours of samples)
//   HIMINBJORG_MEM_TOP           programs shown per seat (8)
//   HIMINBJORG_MEM_STALE_MINUTES a last sample older than this is said to be stale (20)
import { closeSync, existsSync, fstatSync, openSync, readSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

export type LedgerRow = {
  t: string; host?: string; kind: string; name: string; mem_mb: number; anon_mb?: number; swap_mb?: number;
  peak_mb?: number; cpu_s?: number; n?: number; gen?: string | number;
};
type Point = { at: number; weight: number; cpu: number; gen: string; row: LedgerRow };
export type Signal = { key: string; line: string };
export type ProgramView = {
  key: string; kind: string; name: string; mb: number; swapMb: number; n: number;
  trendMb: number | null; overSeconds: number; cpuPct: number | null; signal: string; off: boolean;
};
export type SeatView = { host: string; at: string; ageSeconds: number; stale: boolean; count: number; top: ProgramView[] };
export type MemoryView = { seats: SeatView[]; red: Signal[]; off: Signal[]; ledger: string };
export type MemoryReading = { view: MemoryView | null; why: string };

const MiB = 1 << 20;
const num = (v: unknown, d: number) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : d);

/** Memory plus swap, as box-watch weighs it: a cgroup's anonymous memory (its page cache is no leak), else resident. */
export const weight = (r: LedgerRow) => Number(r.anon_mb ?? r.mem_mb ?? 0) + Number(r.swap_mb ?? 0);
const keyOf = (r: LedgerRow) => `${r.host ?? ''}|${r.kind}:${r.name}`;

export function ledgerPath(home: string, env: Record<string, string | undefined> = process.env): string {
  if (env.HIMINBJORG_MEM_LEDGER) return env.HIMINBJORG_MEM_LEDGER;
  if (env.BOX_LEDGER_DIR) return join(env.BOX_LEDGER_DIR, 'mem-ledger.jsonl');
  return home ? join(home, 'state', 'ward', 'mem-ledger.jsonl') : '';
}

/** A signal's key is `<signal>:<kind>:<name>` (or `running-off:<unit>`); the row it speaks of is `<kind>:<name>`. */
export function signalTarget(key: string): string {
  const [signal, ...rest] = key.split(':');
  return signal === 'running-off' ? `unit:${rest.join(':')}` : rest.join(':');
}

export function readSignals(text: string): { red: Signal[]; off: Signal[] } {
  try {
    const doc = JSON.parse(text);
    const list = (x: unknown): Signal[] => (Array.isArray(x) ? x : [])
      .filter((s) => s && typeof s.key === 'string').map((s) => ({ key: s.key, line: String(s.line ?? '') }));
    return { red: list(doc?.red), off: list(doc?.off) };
  } catch { return { red: [], off: [] }; }
}

const human = (s: number) => {
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
};

export class MemoryLedger {
  private offset = 0;
  private ino = -1;
  private carry = '';
  private series = new Map<string, Point[]>();
  private signals = { red: [] as Signal[], off: [] as Signal[] };
  private signalsStamp = '';

  constructor(readonly path: string, private env: Record<string, string | undefined> = process.env) {}

  private get windowMs() { return num(this.env.HIMINBJORG_MEM_TREND_HOURS, 6) * 3600_000; }

  /** Take in ledger text (whole lines). Exposed so a test can hand in invented samples. */
  absorb(text: string): void {
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      let r: LedgerRow;
      try { r = JSON.parse(line); } catch { continue; }              // one torn line is one missing sample
      const at = Date.parse(r?.t ?? '');
      if (!r || !Number.isFinite(at) || !r.kind || !r.name) continue;
      const key = keyOf(r);
      const pts = this.series.get(key) ?? [];
      pts.push({ at, weight: weight(r), cpu: Number(r.cpu_s ?? NaN), gen: String(r.gen ?? ''), row: r });
      this.series.set(key, pts);
    }
    this.prune();
  }

  private prune(): void {
    let newest = 0;
    for (const pts of this.series.values()) newest = Math.max(newest, pts[pts.length - 1].at);
    const from = newest - this.windowMs;
    for (const [k, pts] of this.series) {
      const kept = pts.filter((p) => p.at >= from);
      if (kept.length) this.series.set(k, kept); else this.series.delete(k);
    }
  }

  /** Read what box-watch appended since the last read. False when there is no ledger to read. */
  private pull(): boolean {
    let fd: number;
    try { fd = openSync(this.path, 'r'); } catch { return false; }
    try {
      const st = fstatSync(fd);
      const tail = num(this.env.HIMINBJORG_MEM_TAIL_BYTES, 4 * MiB);
      if (st.ino !== this.ino || st.size < this.offset) {         // first read, or a rotated ledger
        this.series.clear();
        this.carry = '';
        this.ino = st.ino;
        this.offset = Math.max(0, st.size - tail);
        if (this.offset > 0) this.carry = '\u0000';                 // the first line read is torn: skip it
      }
      if (st.size - this.offset > tail) {                           // fell far behind: keep only the newest stretch
        this.series.clear();
        this.offset = st.size - tail;
        this.carry = '\u0000';
      }
      const want = st.size - this.offset;
      if (want > 0) {
        const buf = Buffer.alloc(want);
        const got = readSync(fd, buf, 0, want, this.offset);
        this.offset += got;
        let text = this.carry + buf.subarray(0, got).toString('utf8');
        if (this.carry === '\u0000') text = text.slice(text.indexOf('\n') + 1);
        const cut = text.lastIndexOf('\n');
        this.carry = cut < 0 ? text : text.slice(cut + 1);
        this.absorb(cut < 0 ? '' : text.slice(0, cut));
      }
    } finally { closeSync(fd); }
    return true;
  }

  private pullSignals(): void {
    const p = join(dirname(this.path), 'mem-ledger-state.json');
    let stamp = '';
    try { const st = statSync(p); stamp = `${st.ino}:${st.size}:${st.mtimeMs}`; } catch { /* no judgement yet */ }
    if (stamp === this.signalsStamp) return;
    this.signalsStamp = stamp;
    let text = '';
    try { text = stamp ? readFileSync(p, 'utf8') : ''; } catch { /* unreadable is none */ }
    this.signals = readSignals(text);
  }

  /** The newest view: per seat, the top programs by memory plus swap, each with its trend. */
  read(now = Date.now()): MemoryReading {
    if (!this.path) return { view: null, why: 'unmeasured: no home, so no memory ledger to read (set YMIR_HOME)' };
    if (!existsSync(this.path) || !this.pull()) {
      return { view: null, why: 'unmeasured: box-watch keeps no memory ledger on this seat yet '
                              + '(state/ward/mem-ledger.jsonl; it samples when bin/ward/box-watch.py runs with BOX_LEDGER on)' };
    }
    this.pullSignals();
    return { view: this.summarize(now), why: '' };
  }

  summarize(now = Date.now()): MemoryView {
    const top = num(this.env.HIMINBJORG_MEM_TOP, 8);
    const staleS = num(this.env.HIMINBJORG_MEM_STALE_MINUTES, 20) * 60;
    const red = new Map(this.signals.red.map((s) => [signalTarget(s.key), s.line]));
    const off = new Set(this.signals.off.map((s) => signalTarget(s.key)));
    const byHost = new Map<string, Point[][]>();
    for (const pts of this.series.values()) {
      const h = pts[pts.length - 1].row.host ?? '';
      byHost.set(h, [...(byHost.get(h) ?? []), pts]);
    }
    const seats: SeatView[] = [];
    for (const [host, all] of byHost) {
      const latest = Math.max(...all.map((p) => p[p.length - 1].at));
      // Only what the newest sample still holds is "now"; a program that has gone is not drawn as running.
      const live = all.filter((p) => p[p.length - 1].at === latest);
      const views = live.map((pts): ProgramView => {
        const last = pts[pts.length - 1];
        const same = pts.filter((p) => p.gen === last.gen);        // a restart begins the trend again
        const first = same[0];
        const span = (last.at - first.at) / 1000;
        const cpu = span > 0 && Number.isFinite(first.cpu) && Number.isFinite(last.cpu) ? (100 * (last.cpu - first.cpu)) / span : null;
        const k = `${last.row.kind}:${last.row.name}`;
        return {
          key: k, kind: last.row.kind, name: last.row.name, mb: Math.round(last.weight),
          swapMb: Math.round(Number(last.row.swap_mb ?? 0)), n: Number(last.row.n ?? 1),
          trendMb: same.length > 1 ? Math.round(last.weight - first.weight) : null, overSeconds: Math.round(span),
          cpuPct: cpu === null || cpu < 0 ? null : Math.round(cpu * 10) / 10, signal: red.get(k) ?? '', off: off.has(k),
        };
      });
      views.sort((a, b) => Number(Boolean(b.signal)) - Number(Boolean(a.signal)) || b.mb - a.mb);
      const shown = [...views.filter((v) => v.signal), ...views.filter((v) => !v.signal).slice(0, top)];
      const age = Math.max(0, Math.round((now - latest) / 1000));
      seats.push({ host, at: new Date(latest).toISOString(), ageSeconds: age, stale: age > staleS, count: views.length, top: shown });
    }
    seats.sort((a, b) => a.host.localeCompare(b.host));
    return { seats, red: this.signals.red, off: this.signals.off, ledger: this.path };
  }
}

/** The words for one program's trend: what it grew or gave back, over how long; or that it has only one sample. */
export function trendWords(v: ProgramView): string {
  if (v.trendMb === null) return 'one sample so far';
  const over = human(v.overSeconds);
  if (Math.abs(v.trendMb) < 5) return `steady over ${over}`;
  return `${v.trendMb > 0 ? '+' : '−'}${Math.abs(v.trendMb)} MB over ${over}`;
}

export { human as humanSpan };
