// memory.test.ts — the memory door reads box-watch's ledger and never samples memory itself (Ymir's plan 409 §4.5).
// Every seat name and number here is invented; nothing is measured.
import { afterEach, describe, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryLedger, ledgerPath, signalTarget, trendWords } from '../server/memory';
import { memoryDoor, NotRead } from '../server/doors';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
function ward(): string {
  const d = mkdtempSync(join(tmpdir(), 'himinbjorg-mem-'));
  dirs.push(d);
  return d;
}

const T0 = Date.parse('2026-01-05T10:00:00Z');
const at = (min: number) => new Date(T0 + min * 60_000).toISOString().replace('.000Z', 'Z');
// The ledger's own row shape (bin/ward/box_ledger.py `tick`): t, host, kind, name, mem_mb, swap_mb, cpu_s, n, gen.
const row = (min: number, host: string, kind: string, name: string, mem: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ t: at(min), host, kind, name, mem_mb: mem, swap_mb: 0, cpu_s: min * 6, n: 1, gen: '100:1', ...extra }) + '\n';

describe('one collector: the tower reads, box-watch samples', () => {
  test('memory.ts reads no /proc and no cgroup — it only reads the ledger box-watch wrote', () => {
    const src = readFileSync(join(import.meta.dir, '..', 'server', 'memory.ts'), 'utf8');
    expect(src).not.toMatch(/['"`]\/proc/);
    expect(src).not.toMatch(/['"`]\/sys\/fs\/cgroup/);
    expect(src).not.toMatch(/child_process|spawnSync|execSync/);
  });

  test('the ledger is where box-watch writes it: <home>/state/ward/mem-ledger.jsonl, or BOX_LEDGER_DIR', () => {
    expect(ledgerPath('/h', {})).toBe('/h/state/ward/mem-ledger.jsonl');
    expect(ledgerPath('/h', { BOX_LEDGER_DIR: '/w' })).toBe('/w/mem-ledger.jsonl');
    expect(ledgerPath('/h', { HIMINBJORG_MEM_LEDGER: '/x.jsonl' })).toBe('/x.jsonl');
    expect(ledgerPath('', {})).toBe('');
  });
});

describe('no ledger is unmeasured, never a calm', () => {
  test('absent: the reading says unmeasured and the door answers NotRead (503)', () => {
    const m = new MemoryLedger(join(ward(), 'mem-ledger.jsonl'), {}).read();
    expect(m.view).toBeNull();
    expect(m.why).toStartWith('unmeasured');
    expect(() => memoryDoor(m)).toThrow(NotRead);
  });
  test('no home: unmeasured, with the reason', () => {
    expect(new MemoryLedger('', {}).read().why).toContain('YMIR_HOME');
  });
});

describe('the door: top programs per seat, with the trend', () => {
  test('per seat, biggest first, the trend over the window, and the CPU share', () => {
    const d = ward();
    const p = join(d, 'mem-ledger.jsonl');
    writeFileSync(p, row(0, 'seat-a', 'unit', 'hall.service', 400) + row(0, 'seat-a', 'program', 'bridge', 100)
      + row(0, 'seat-b', 'unit', 'desk.service', 50)
      + row(60, 'seat-a', 'unit', 'hall.service', 460) + row(60, 'seat-a', 'program', 'bridge', 101)
      + row(60, 'seat-b', 'unit', 'desk.service', 50));
    const m = new MemoryLedger(p, {}).read(T0 + 61 * 60_000);
    expect(m.view!.seats.map((s) => s.host)).toEqual(['seat-a', 'seat-b']);
    const [hall, bridge] = m.view!.seats[0].top;
    expect(hall.name).toBe('hall.service');
    expect(hall.mb).toBe(460);
    expect(trendWords(hall)).toBe('+60 MB over 1 h');
    expect(trendWords(bridge)).toBe('steady over 1 h');
    expect(hall.cpuPct).toBe(10);           // 360 s of CPU over 3600 s
    const door = memoryDoor(m);
    expect(door.number).toBe(0);
    expect(door.rows[0].text).toBe('seat-a — 2 programs measured');
    expect(door.rows[1].text).toBe('hall.service — 460 MB');
    expect(door.rows[1].meta).toContain('+60 MB over 1 h');
  });

  test('a restart begins the trend again: a new generation is not a leak', () => {
    const p = join(ward(), 'mem-ledger.jsonl');
    writeFileSync(p, row(0, 's', 'unit', 'u.service', 100) + row(30, 's', 'unit', 'u.service', 300, { gen: '200:1' }));
    const [u] = new MemoryLedger(p, {}).read(T0 + 31 * 60_000).view!.seats[0].top;
    expect(u.trendMb).toBeNull();
    expect(trendWords(u)).toBe('one sample so far');
  });

  test("box-watch's red signal is red and first; a switched-off one is shown and never red", () => {
    const d = ward();
    const p = join(d, 'mem-ledger.jsonl');
    writeFileSync(p, row(0, 's', 'unit', 'big.service', 900) + row(0, 's', 'unit', 'small.service', 40)
      + row(0, 's', 'unit', 'stopped.service', 30));
    writeFileSync(join(d, 'mem-ledger-state.json'), JSON.stringify({
      red: [{ key: 'leak:unit:small.service', line: 'small.service grew 80 MB over 6 h' }],
      off: [{ key: 'idle-burn:unit:stopped.service', line: 'stopped.service burns 5% of a core' }],
    }));
    const door = memoryDoor(new MemoryLedger(p, {}).read(T0 + 60_000));
    expect(door.number).toBe(1);
    expect(door.rows[1].text).toBe('small.service — 40 MB');
    expect(door.rows[1].tone).toBe('red');
    const stopped = door.rows.find((r) => r.text.startsWith('stopped.service'))!;
    expect(stopped.tone).toBe('');
    expect(stopped.meta).toContain('switched off');
    expect(door.rows.some((r) => r.tone === 'red' && r.text.includes('stopped'))).toBe(false);
  });

  test('a seat whose last sample is old is said to be stale', () => {
    const p = join(ward(), 'mem-ledger.jsonl');
    writeFileSync(p, row(0, 's', 'unit', 'u.service', 10));
    const door = memoryDoor(new MemoryLedger(p, {}).read(T0 + 90 * 60_000));
    expect(door.rows[0].tone).toBe('amber');
    expect(door.rows[0].meta).toContain('stale');
  });

  test('signal keys name their row', () => {
    expect(signalTarget('leak:unit:a.service')).toBe('unit:a.service');
    expect(signalTarget('budget:container:container x:y')).toBe('container:container x:y');
    expect(signalTarget('running-off:a.service')).toBe('unit:a.service');
  });
});

describe('a file that only grows is read only where it grew', () => {
  test('appended lines are taken in; a torn last line waits for its end', () => {
    const p = join(ward(), 'mem-ledger.jsonl');
    writeFileSync(p, row(0, 's', 'unit', 'u.service', 100));
    const led = new MemoryLedger(p, {});
    expect(led.read(T0).view!.seats[0].top[0].mb).toBe(100);
    const next = row(10, 's', 'unit', 'u.service', 150);
    appendFileSync(p, next.slice(0, 20));                      // box-watch is mid-write
    expect(led.read(T0 + 10 * 60_000).view!.seats[0].top[0].mb).toBe(100);
    appendFileSync(p, next.slice(20));
    const u = led.read(T0 + 10 * 60_000).view!.seats[0].top[0];
    expect(u.mb).toBe(150);
    expect(u.trendMb).toBe(50);
  });

  test('a rotated ledger (a new file) is begun again, not read past its end', () => {
    const d = ward();
    const p = join(d, 'mem-ledger.jsonl');
    writeFileSync(p, row(0, 's', 'unit', 'old.service', 100).repeat(3));
    const led = new MemoryLedger(p, {});
    led.read(T0);
    renameSync(p, join(d, 'mem-ledger-2026-W01.jsonl'));
    writeFileSync(p, row(5, 's', 'unit', 'new.service', 70));
    const top = led.read(T0 + 5 * 60_000).view!.seats[0].top;
    expect(top.map((t) => t.name)).toEqual(['new.service']);
  });

  test('the first read takes only the tail of a long ledger, and skips its torn first line', () => {
    const p = join(ward(), 'mem-ledger.jsonl');
    let text = '';
    for (let i = 0; i < 200; i++) text += row(i, 's', 'unit', 'u.service', 100 + i);
    writeFileSync(p, text);
    const u = new MemoryLedger(p, { HIMINBJORG_MEM_TAIL_BYTES: '2000' }).read(T0 + 200 * 60_000).view!.seats[0].top[0];
    expect(u.mb).toBe(299);
    expect(u.trendMb).toBeGreaterThan(0);
    expect(u.trendMb).toBeLessThan(30);                         // only the tail was read
  });
});
