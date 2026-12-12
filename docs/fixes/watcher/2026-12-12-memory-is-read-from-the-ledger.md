# Memory is read from box-watch's ledger, never sampled twice

**Component:** watcher · **Date:** 2026-12-12 · **Plans:** Ymir's 409 (§4.5, one collector) and 370 (item 4)

## What was missing

The tower showed only the machine's memory and swap totals. It could not say *who* held the memory, or whether a
program was growing. Ymir's box-watch already samples every house program, unit and container into its memory ledger
(zerwiz/ymir#1058). A second sampler in the tower would have doubled the cost and could disagree with the first.

## What changed

- `server/memory.ts` reads `<home>/state/ward/mem-ledger.jsonl` and box-watch's judgement, `mem-ledger-state.json`.
  The first read takes the ledger's tail. Every later read takes only the bytes appended since. A rotated ledger is
  begun again. It reads no `/proc`, no cgroup and runs no command.
- `server/doors.ts` gains `memoryDoor`: per seat, the top programs by memory plus swap, each with its trend and CPU
  share. Box-watch's red signals are red and listed first. A signal box-watch holds quiet because the operator switched
  the service off is shown and never red (plan 404). The tower does not ring them; box-watch already did.
- `server/main.ts` serves `/doors/memory` and `/api/memory`. With no ledger it answers 503 `unmeasured: …`.
- `bin/door.sh memory` gives the door as a command.
- `app.yaml` declares the tower's budget: `{ memory_mb: 120, idle_cpu_pct: 2 }`, from a measured 54 MB at idle.

## Proof

- `bun test tests`: `tests/memory.test.ts` covers the absent ledger, the trend per seat, a restart that begins the trend
  again, red and switched-off signals, a stale seat, a torn last line, rotation, and a tail-only first read. It also
  checks that `memory.ts` reads no `/proc` or cgroup and spawns nothing.
- Live on a dev seat, from its real ledger: 92 programs on one seat, trends over 15 min; with no ledger, 503
  `unmeasured`.
