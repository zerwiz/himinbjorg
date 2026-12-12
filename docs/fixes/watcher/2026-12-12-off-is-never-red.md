# Retired or switched off is never red

**Component:** watcher · **Date:** 2026-12-12 · **Plan:** Ymir's 404 ("the operator's switch is the truth")

## What was wrong

The tower believed only one sign of "off on purpose": `expect: off` in the register. Everything else the operator had
stopped, retired or moved rang as a fault:

- a register row with `expect: retired` (or `moved`) was not understood, and the door prober called it a row with no
  `expect:` key;
- the desk's Stop was not read at all;
- a unit that exits 78, the house's "not enabled on this machine", was `failed` and red;
- a tunnel that serves only stopped or retired surfaces was `dead` and red, and rang.

On the heart, 2026-12-12: 2 services and 15 tunnels red, among them surfaces the operator had stopped.

## What changed

- `server/switches.ts` (new) reads what is off: the register's words (`off`, `retired`, `moved`, `removed`,
  `disabled`), the desk's `<home>/state/desk-switches.json` exactly as Ymir's box-watch reads it, and this seat's
  `HIMINBJORG_OFF`. It also marks every public hostname of an off row (`host:<name>`), unless another row still expects
  that hostname on.
- `server/probe.ts`: a service off by any of those, or whose unit exited 78, is `off` with its reason (`offWhy`).
  `systemctl show` now also reads `ExecMainStatus`. Off but running stays `up`.
- `server/tunnels.ts`: a tunnel switched off, or whose every failing hostname is off, carries `offWhy`.
- `server/watcher.ts`: such a tunnel is never a fault, so it never rings.
- `server/doors.ts`: off rows show the reason and are never coloured. The counts leave them out and name them.
- `bin/house-status.sh`: `retired`, `moved`, `removed` and `disabled` are off, not a missing key.

## Proof

- `bun test tests`: 59 pass. `tests/off-is-never-red.test.ts` covers each source, exit 78, a real failure that still
  rings, the doors' tones and counts, the tunnel and hostname rules, a shared hostname, and the door prober.
- On the heart, as a throwaway process (another port, its own state directory, alerts off). With no marks, one tunnel
  whose hostname is `expect: off` in the register stopped being red (15 → 14). With
  one stopped service and one dead tunnel named in `HIMINBJORG_OFF`, both showed as off with no colour: services 2 → 1, tunnels 14 → 13.
