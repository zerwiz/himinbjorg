// switched.test.ts — a service the operator switched off at Gimlé's desk is OFF, and rings no alarm.
import { describe, expect, test } from 'bun:test';
import { switchedOffParts } from '../server/switched';
import { judgeService, type Facts, type Unit } from '../server/probe';
import { faultsOf } from '../server/watcher';

const LIST = [
  'services:',
  '  - { name: site,  group: Sites, label: Site, url: https://site.example.org, units: [site.service] }',
  '  - { name: code,  group: Apps, label: Code, containers: [forge] }',
  '  - { name: blog,  group: Sites, label: Blog, sudo_units: [blog-web.service] }',
  '  - { name: other, group: Apps, label: Other, units: [other.service, other-tunnel.service] }',
].join('\n');

const unit = (id: string, active: string): Unit =>
  ({ id, scope: 'user', load: 'loaded', active, sub: active === 'active' ? 'running' : 'dead', since: '', memory: null, restarts: 0, result: 'success' });

const facts = (): Facts => ({
  ports: new Set(),
  units: new Map([['site.service', unit('site.service', 'inactive')], ['other.service', unit('other.service', 'inactive')],
                  ['blog-web.service', unit('blog-web.service', 'inactive')]]),
  containers: new Map([['forge', { name: 'forge', state: 'exited', status: 'Exited (0)', image: 'forgejo', project: '' }]]),
  lastError: () => '',
  at: 0,
});

describe('switched off at the desk', () => {
  test('the marked names give their units, system units and containers, and nothing else', () => {
    const off = switchedOffParts(LIST, new Set(['site', 'code', 'blog']));
    expect([...off].sort()).toEqual(['blog-web.service', 'forge', 'site.service']);
    expect(switchedOffParts(LIST, new Set()).size).toBe(0);
  });
  test('a switched-off service is off and is no fault; an unmarked one that is down still rings', () => {
    const off = switchedOffParts(LIST, new Set(['site', 'code', 'blog']));
    const rows = [
      { name: 'site', unit: 'site.service' }, { name: 'forge' }, { name: 'blog', unit: 'blog-web.service' },
      { name: 'other', unit: 'other.service' },
    ] as any[];
    const services = rows.map((r) => judgeService(r, facts(), off));
    expect(services.map((s) => s.state)).toEqual(['off', 'off', 'off', 'down']);
    expect(faultsOf(services, null, null).map((f) => f.key)).toEqual(['service.other']);
  });
});
