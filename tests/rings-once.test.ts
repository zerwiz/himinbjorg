// rings-once.test.ts — a gauge in alarm rings once and holds (plan 404's law, the tower's errand "rings once").
// Every number here is invented; nothing is measured and no alert is sent (bun test: NODE_ENV=test).
import { describe, expect, test } from 'bun:test';
import { hostFaults, gaugeLaw, type Host } from '../server/host';
import { faultsOf, newFaults, readHeld, type Held, type Reading } from '../server/watcher';
import { hostDoor } from '../server/doors';

const LAW = gaugeLaw({});
const swapAt = (pct: number): Host => ({ disk: null, memory: null, swap: { used: pct, total: 100, pct }, gpus: [], at: '' });

/** Run the watcher's law over a day of swap readings; return what rang, as notify keys and texts. */
function day(readings: number[], start: Held = new Map()) {
  let held = start;
  const rang: Array<{ key: string; text: string }> = [];
  for (const pct of readings) {
    const now = faultsOf(null, null, swapAt(pct), held);
    const { fresh, remember } = newFaults(held, now);
    for (const f of fresh) rang.push({ key: `himinbjorg.${f.notifyKey ?? f.key}`, text: f.text });
    held = remember;
  }
  return { rang, held };
}

describe('a gauge in alarm rings once', () => {
  test('the measured day — 95, 96, 97, 98 % — is ONE alarm, not four', () => {
    const { rang } = day([95, 96, 97, 98]);
    expect(rang).toHaveLength(1);
    expect(rang[0].key).toBe('himinbjorg.host.swap');
  });

  test('its notify key never carries the moving number', () => {
    // From 95 to 100 % the gauge reads six numbers; its keys are only the two STATED steps.
    const keys = new Set<string>();
    for (let pct = 95; pct <= 100; pct++) for (const f of hostFaults(swapAt(pct), {}, LAW)) keys.add(f.notifyKey);
    expect([...keys]).toEqual(['host.swap', 'host.swap.step-99']);
    for (const pct of [96, 97, 98, 100]) for (const k of keys) expect(k).not.toContain(String(pct));
  });

  test('drifting at the line does not flap: 95, 94, 95, 93, 96 rings once', () => {
    expect(day([95, 94, 95, 93, 96]).rang).toHaveLength(1);
  });

  test('crossing a higher stated step rings once more, and falling back under it does not ring', () => {
    const { rang } = day([95, 97, 99, 100, 98, 99, 97]);
    expect(rang.map((r) => r.key)).toEqual(['himinbjorg.host.swap', 'himinbjorg.host.swap.step-99']);
  });

  test('it clears only below the first step less the margin, and a return after that is new', () => {
    const { rang, held } = day([96, 91, 89, 95]);
    expect(rang).toHaveLength(2);                 // 96 rang; 91 held; 89 cleared; 95 is a new alarm
    expect(held.get('host.swap')).toBe(95);
    expect(day([96, 89]).held.has('host.swap')).toBe(false);
  });

  test('the words say where it stands and what makes it ring again', () => {
    const [f] = hostFaults(swapAt(97), {}, LAW);
    expect(f.text).toBe('swap 97% used — over the 95% step; rings again above 99% or when it falls below 90% and returns');
  });

  test('a service or a tunnel keeps its law: new rings, standing is quiet', () => {
    const f = [{ key: 'service.desk', text: 'desk is failed' }];
    const first = newFaults(new Map(), f);
    expect(first.fresh).toHaveLength(1);
    expect(newFaults(first.remember, f).fresh).toHaveLength(0);
  });
});

describe('the stated steps', () => {
  test('defaults: disk 90 · 95 · 99, memory and swap 95 · 99, clear margin 5', () => {
    expect(LAW).toEqual({ disk: [90, 95, 99], memory: [95, 99], swap: [95, 99], clearMargin: 5 });
  });
  test('each seat may state its own', () => {
    const law = gaugeLaw({ HIMINBJORG_SWAP_STEPS: '80, 90 98', HIMINBJORG_DISK_ALARM_PCT: '85', HIMINBJORG_GAUGE_CLEAR_MARGIN: '2' });
    expect(law.swap).toEqual([80, 90, 98]);
    expect(law.disk).toEqual([85, 95, 99]);
    expect(law.clearMargin).toBe(2);
  });
});

describe('what the watcher remembers', () => {
  test('today: each standing fault with the step it rang at', () => {
    expect([...readHeld('{"host.swap":99,"service.desk":0}')]).toEqual([['host.swap', 99], ['service.desk', 0]]);
  });
  test('the older list of keys is still read, so an update does not ring everything again', () => {
    expect([...readHeld('["host.swap","tunnel.alpha"]')]).toEqual([['host.swap', 0], ['tunnel.alpha', 0]]);
    expect(newFaults(readHeld('["host.swap"]'), hostFaults(swapAt(96), { 'host.swap': 0 }, LAW)).fresh).toHaveLength(0);
  });
  test('an unreadable memory is empty, never a crash', () => {
    expect(readHeld('not json').size).toBe(0);
  });
});

describe('the host door agrees with the alarm', () => {
  test('a held alarm stays red under its line; a gauge near its line is amber', () => {
    const held = faultsOf(null, null, swapAt(93), new Map([['host.swap', 95]]));
    const reading: Reading = { at: '', self: null, services: null, servicesWhy: '', skipped: 0, elsewhere: 0, tunnels: null,
                               tunnelsWhy: '', host: swapAt(93), faults: held };
    const swap = hostDoor(reading).rows.find((r) => r.text.startsWith('swap'))!;
    expect(swap.tone).toBe('red');
    expect(swap.meta).toContain('in alarm over the 95% step');
    const calm = hostDoor({ ...reading, faults: [] }).rows.find((r) => r.text.startsWith('swap'))!;
    expect(calm.tone).toBe('amber');
  });
});
