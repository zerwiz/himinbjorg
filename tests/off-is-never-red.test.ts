// off-is-never-red.test.ts — retired or switched off is never red and never an alarm (Ymir's plan 404, "the operator's
// switch is the truth"). Every name and number here is invented; nothing is measured and no alert is sent.
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseRegister } from '../server/register';
import { judgeService, parseShow, type Facts, type Unit } from '../server/probe';
import { judgeTunnels } from '../server/tunnels';
import { faultsOf, type Reading } from '../server/watcher';
import { servicesDoor, tunnelsDoor } from '../server/doors';
import { parseDeskSwitches, readSwitches, switchedOff, expectedOff, offHosts } from '../server/switches';

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'himinbjorg-off-')); dirs.push(d); return d; };

const unit = (id: string, active: string, sub = 'dead', status: number | null = null): Unit =>
  ({ id, scope: 'user', load: 'loaded', active, sub, since: '', memory: null, restarts: 0, result: active === 'failed' ? 'exit-code' : 'success', status });

const REGISTER = [
  '  - { name: "old-site", class: house, port: 4101, expect: retired, owner: ymir }',
  '  - { name: "moved-board", class: house, port: 4102, expect: moved, owner: ymir }',
  '  - { name: "quiet", class: house, unit: "quiet.service", expect: off, owner: ymir }',
  '  - { name: "desk-off", class: house, unit: "desk-off.service", owner: ymir }',
  '  - { name: "review-watch", class: house, unit: "review-watch.service", owner: ymir }',
  '  - { name: "broken", class: house, unit: "broken.service", owner: ymir }',
].join('\n');

function facts(off = new Map<string, string>()): Facts {
  return {
    ports: new Set<number>(),
    units: new Map([
      ['quiet.service', unit('quiet.service', 'failed', 'failed', 1)],
      ['desk-off.service', unit('desk-off.service', 'failed', 'failed', 1)],
      ['review-watch.service', unit('review-watch.service', 'failed', 'failed', 78)],
      ['broken.service', unit('broken.service', 'failed', 'failed', 1)],
    ]),
    containers: new Map(), lastError: () => 'boom', at: 0, off,
  };
}

const reading = (over: Partial<Reading>): Reading => ({ at: '', self: null, services: null, servicesWhy: '', skipped: 0, elsewhere: 0,
  tunnels: null, tunnelsWhy: '', host: null, faults: [], ...over });

describe('retired or switched off is never red', () => {
  const desk = new Map([['desk-off', 'switched off at the desk by the operator']]);
  const services = parseRegister(REGISTER).rows.map((r) => judgeService(r, facts(desk)));
  const by = (n: string) => services.find((s) => s.name === n)!;

  test('the register: retired, moved and off are off, with the reason', () => {
    expect(by('old-site').state).toBe('off');
    expect(by('old-site').offWhy).toBe('retired in the register');
    expect(by('moved-board').offWhy).toBe('moved in the register');
    expect(by('quiet').offWhy).toBe('expected off in the register');
  });

  test("the desk's switch is the truth", () => {
    expect(by('desk-off').state).toBe('off');
    expect(by('desk-off').offWhy).toContain('switched off at the desk');
  });

  test('a unit that exits 78 is "not enabled on this machine", not failed', () => {
    expect(by('review-watch').state).toBe('off');
    expect(by('review-watch').offWhy).toBe('not enabled on this machine (exit 78)');
  });

  test('a real failure still rings', () => {
    expect(by('broken').state).toBe('failed');
    const faults = faultsOf(services, null, null);
    expect(faults.map((f) => f.key)).toEqual(['service.broken']);
  });

  test('the services door colours nothing off, and counts only the real failure', () => {
    const door = servicesDoor(reading({ services }));
    expect(door.number).toBe(1);
    for (const row of door.rows.filter((r) => !r.text.startsWith('broken'))) expect(row.tone).toBe('');
    expect(door.rows.find((r) => r.text.startsWith('old-site'))!.meta).toContain('retired in the register');
  });

  test('off but running is up — the switch never hides a running service', () => {
    const f = facts();
    f.units.set('quiet.service', unit('quiet.service', 'active', 'running'));
    const [s] = parseRegister('  - { name: "quiet", unit: "quiet.service", expect: off, owner: ymir }').rows.map((r) => judgeService(r, f));
    expect(s.state).toBe('up');
    expect(s.offWhy).toBeUndefined();
  });
});

describe('a tunnel switched off is shown, never red, never rung', () => {
  const cfg = (tunnel: string) => ({ file: '', tunnel, ingress: [{ hostname: `${tunnel}.example.org`, port: 4200 }] });
  const listed = [{ id: '1', name: 'old', connections: 0 }, { id: '2', name: 'live-one', connections: 2 }, { id: '3', name: 'gone', connections: 0 }];
  const tunnels = judgeTunnels(listed, [cfg('old'), cfg('live-one'), cfg('gone')], new Set([4200]),
    new Map([['tunnel:old', 'switched off at the desk']]));

  test('the switched-off tunnel carries its reason; the dead one does not', () => {
    expect(tunnels.find((t) => t.name === 'old')!.offWhy).toBe('switched off at the desk');
    expect(tunnels.find((t) => t.name === 'gone')!.offWhy).toBeUndefined();
  });
  test('only the dead one is a fault and red', () => {
    expect(faultsOf(null, tunnels, null).map((f) => f.key)).toEqual(['tunnel.gone']);
    const door = tunnelsDoor(reading({ tunnels }));
    expect(door.number).toBe(1);
    expect(door.rows.find((r) => r.text.startsWith('tunnel old'))!.tone).toBe('');
    expect(door.unit).toContain('1 switched off');
  });
});

describe('a tunnel that serves only off things is off', () => {
  const rows = parseRegister([
    '  - { name: "mail-old", host: "mail.example.org", expect: retired, owner: ymir }',
    '  - { name: "share", host: "board.example.org", expect: off, owner: ymir }',
    '  - { name: "board-ai", host: "board.example.org", owner: ymir }',
    '  - { name: "desk-thing", host: "thing.example.org", owner: ymir }',
  ].join('\n')).rows;
  const off = offHosts(new Map([['desk-thing', 'switched off at the desk']]), rows);
  const cfg = (tunnel: string, hostname: string, port = 4300) => ({ file: '', tunnel, ingress: [{ hostname, port }] });
  const tunnels = judgeTunnels(
    [{ id: '1', name: 'mail', connections: 0 }, { id: '2', name: 'board', connections: 0 }, { id: '3', name: 'thing', connections: 1 }],
    [cfg('mail', 'mail.example.org'), cfg('board', 'board.example.org'), cfg('thing', 'thing.example.org')], new Set(), off);
  const t = (n: string) => tunnels.find((x) => x.name === n)!;

  test('every hostname retired in the register: the dead tunnel is off', () => {
    expect(t('mail').offWhy).toContain('mail-old — retired in the register');
  });
  test('switched off at the desk: nothing behind it is off, not red', () => {
    expect(t('thing').verdict).toBe('nothing behind');
    expect(t('thing').offWhy).toContain('switched off at the desk');
  });
  test('a hostname another row still expects on keeps the tunnel red', () => {
    expect(off.has('host:board.example.org')).toBe(false);
    expect(t('board').offWhy).toBeUndefined();
    expect(faultsOf(null, tunnels, null).map((f) => f.key)).toEqual(['tunnel.board']);
  });
});

describe('where the switches are read', () => {
  test("the desk's file, in each shape box-watch reads", () => {
    expect([...parseDeskSwitches(JSON.stringify({ services: [{ service: 'a', state: 'off', by: 'Ada' }, { service: 'b', state: 'on' }] }))])
      .toEqual([['a', 'switched off at the desk by Ada']]);
    expect([...parseDeskSwitches('{"c": "stopped", "d": "running"}').keys()]).toEqual(['c']);
    expect(parseDeskSwitches('not json').size).toBe(0);
  });
  test('<home>/state/desk-switches.json and HIMINBJORG_OFF', () => {
    const home = tmp();
    mkdirSync(join(home, 'state'));
    writeFileSync(join(home, 'state', 'desk-switches.json'), JSON.stringify({ services: [{ service: 'site', state: 'off' }] }));
    const sw = readSwitches(home, { HIMINBJORG_OFF: 'tunnel:old other.service' });
    expect(switchedOff(sw, 'site.service')).toContain('desk');
    expect(switchedOff(sw, 'other')).toContain('HIMINBJORG_OFF');
    expect(switchedOff(sw, 'tunnel:old')).toContain('HIMINBJORG_OFF');
    expect(switchedOff(sw, 'nobody')).toBe('');
    expect(readSwitches('', {}).size).toBe(0);
  });
  test("the register's words", () => {
    expect(expectedOff('on')).toBe('');
    expect(expectedOff('Retired')).toBe('retired in the register');
  });
  test('systemctl show carries the exit status', () => {
    const [u] = parseShow('Id=a.service\nLoadState=loaded\nActiveState=failed\nSubState=failed\nResult=exit-code\nExecMainStatus=78\n', 'user');
    expect(u.status).toBe(78);
  });
});

describe('the door prober reads retired as off', () => {
  test('no "row has no expect" finding, and no delta, for a retired row that is down', () => {
    const d = tmp();
    const reg = join(d, 'services.yaml');
    writeFileSync(reg, 'services:\n  - { name: "old-site", class: house, expect: retired }\n');
    mkdirSync(join(d, 'cf'));
    const out = spawnSync('bash', [join(import.meta.dir, '..', 'bin', 'house-status.sh')], {
      encoding: 'utf8', timeout: 30_000,
      env: { ...process.env, HOUSE_STATUS_SERVICES: reg, HOUSE_STATUS_CFDIR: join(d, 'cf'), HOUSE_STATUS_STATE: join(d, 'state.json') },
    });
    expect(out.stdout).toContain('"old-site","house","-","retired","down"');
    expect(out.stdout).not.toContain('no expect');
    expect(out.stdout).toContain('deltas[0]');
  });
});
