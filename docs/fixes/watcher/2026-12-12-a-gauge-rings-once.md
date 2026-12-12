# A gauge in alarm rings once, and holds

**Component:** watcher · **Date:** 2026-12-12 · **Plans:** Ymir's 404 (a real failure rings once) and 370

## What was wrong

The swap alarm rang four times in one day on the heart: "swap 95 % used", "96 %", "97 %", "98 %". The fault's key was
stable (`host.swap`), but the gauge drifted across its line. Each time it dipped under 95 % the fault cleared, and
each time it came back it was a new fault, so it rang again. The alarm road's hourly fold then counted the repeats
("repeated 3× since the last line") instead of holding them.

## What changed

- `server/host.ts`: each gauge has **stated steps** (disk 90 · 95 · 99, memory and swap 95 · 99, each settable). A
  gauge rings at its first step and then **holds**. It rings again only when it crosses a higher stated step. It
  clears only when it falls below its first step by the clear margin (5 points), so drifting at the line is one
  alarm. The alert key is `host.<gauge>` at the first step and `host.<gauge>.step-<step>` above it: a stated number,
  never the moving one.
- `server/watcher.ts`: the watcher remembers the step each fault rang at (`faults.json` is now `{key: step}`). The
  older list of keys is still read, as "rang at its first step", so the update does not ring anything again.
- `server/doors.ts`: the host door is red exactly while the alarm stands (held alarms included), and says which step it
  is over; amber is within ten points of the first step.
- `.github/workflows/tests.yml`: CI now runs `bun test tests`. Before, it ran only the gates.

## Proof

- `bun test tests`: 31 pass. `tests/rings-once.test.ts` replays the measured day (95, 96, 97, 98 → one alarm), drift
  at the line (95, 94, 95, 93, 96 → one), a higher step (→ one more, keyed `step-99`), the clear and return, the
  older memory file, and the door's tone.
