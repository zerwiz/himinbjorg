# 2026-12-13 — a service switched off at Gimlé's desk is off, not down

The operator: *"if i turn off anything from gimles ui it should not be an alarm or rebooted again"*.

## What was wrong

The tower believed only the register's `expect: off`. A service the operator switched off at the desk
(`gimle-svc stop NAME`, which leaves a mark in its switch dir) was judged **down**, and its first cycle rang a
Telegram alarm ("emmacare is down — no agent answered in 10 min", 2026-12-12 22:09).

## What changed

- `server/switched.ts`: reads the desk's marks (`GIMLE_SWITCH_DIR`, else `~/.local/state/gimle/switched-off/`) and the
  desk's list (`GIMLE_SERVICES_FILE`, else `$YMIR_HOME/config/gimle/services.yaml`), and answers the units, system
  units and containers of every marked name.
- `server/probe.ts`: `judgeService` takes that set; a service not up whose unit or container is in it is `off`.
- `server/watcher.ts`: passes the set every cycle. An `off` service is no fault, so nothing rings.

Pressing Start at the desk removes the mark, and the service is watched (and alarmed) as before.

## Test

`tests/switched.test.ts`: the marked names give exactly their units, system units and containers; a marked service
that is down is `off` and no fault, while an unmarked one that is down still rings. `bun test tests`: 33 pass.

## Second pass — matched by host too

Live, `whynotproductions` still rang: its register row names only its host and port, not the unit the desk
switches (`whynot-homepage.service`). The desk list's `url` host is now part of the switched-off set, and a row
whose `host` is in it is off.
