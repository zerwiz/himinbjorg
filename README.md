# Himinbjörg — the watchtower

Himinbjörg is where the warden looks from. It reads what the house's watchers write and shows it: the hound's judged
findings, its heartbeat, the pause marker, and the doors this machine hosts. It never starts, stops or closes
anything (RULES/02).

> [!IMPORTANT]
> This repository is public. Its gates (secrets, personal data, identity, the vault) landed before any code did, and
> every pull request runs them. Nothing private belongs here (RULES/01).

## Where it fits

The house is looked at in **Valaskjálf**, the command hall in Gimlé. Himinbjörg is the watcher behind it: it measures,
and the hall shows. Its own page is small on purpose. It is what still answers on this machine when Gimlé is down.
Hlidskjalf's hound pill reads the tower and links to it.

## Install

Through Ymir, which gives it its own home under `~/.local/share/ymir-apps/himinbjorg/`:

```bash
bin/apps/apps.sh install himinbjorg      # in Ymir
ymir-app himinbjorg                      # open it
```

From a plain clone, you need [bun](https://bun.sh):

```bash
./install.sh            # packages, the page built into ui/dist, and the hooks seated
./start.sh              # the server (127.0.0.1:3896), then the window
./start.sh --server     # the server only, for a machine with no desk
```

`./activate.sh` seats the launcher entry and the user unit `himinbjorg.service`. The unit is not enabled for you:
`systemctl --user enable --now himinbjorg.service` makes the tower watch from boot.

## What it reads

| Source | What it gives |
|---|---|
| `$YMIR_HOME/state/garmr/judged.jsonl` and `PAUSED` | The hound's judged findings, and whether it is paused |
| `/var/log/ymir/garmr/` (`HIMINBJORG_GARMR_LOG`) | The hound's heartbeat (a silent hound is a finding) and its raw findings |
| `$YMIR_HOME/state/assistant/` | The assistant's heartbeat and today's answers |
| `$YMIR_HOME/config/services.yaml`, through `bin/house-status.sh` | The doors this machine hosts, and whether each answers |

### The watcher

Every minute the tower measures what this machine runs and keeps the newest reading:

- **Services.** Each row of the services register is judged on the machine that runs it: the machine its `machine:`
  field names, or the heart when it names none. Each is matched to a systemd unit or a container of its name, or to
  its port. The states are up, down, restarting, failed, off (stopped on purpose, `expect: off`) and unmeasured. A
  container the register does not name is still shown, in its own group.
- **Tunnels.** `cloudflared tunnel list` and this machine's `~/.cloudflared/config-*.yml`. A tunnel is live, dead,
  has nothing behind it, or has no config on this machine.
- **The host.** Disk, memory, swap and the GPU.

A new fault (a registered service down, failed or restarting, this machine's tunnel dead or empty, a disk at 90 %, a
full swap) sends **one** line through Ymir's alarm road (`bin/notify/send.sh`). It is not sent again while the fault
stands. No alert is sent from a test, with `HIMINBJORG_ALERTS=0`, or where Ymir is not installed.

A gauge (disk, memory, swap) rings once at its first stated step and then holds. It rings again only when it crosses
a higher stated step, or after it has fallen below its first step by the clear margin and come back. Its alert key
names the stated step, never the moving number, so 95, 96, 97 and 98 % are one alarm.

| Setting | Default | Means |
|---|---|---|
| `HIMINBJORG_DISK_ALARM_PCT` | `90` | The disk's first step |
| `HIMINBJORG_DISK_STEPS` | `90 95 99` | The disk's stated steps |
| `HIMINBJORG_MEMORY_STEPS` | `95 99` | Memory's stated steps |
| `HIMINBJORG_SWAP_STEPS` | `95 99` | Swap's stated steps |
| `HIMINBJORG_GAUGE_CLEAR_MARGIN` | `5` | Points under the first step at which a held alarm clears |

### Retired or switched off is never red

What the operator turned off on purpose is shown with its reason, and is never red and never an alarm (Ymir's plan
404, "the operator's switch is the truth"). The tower believes four sources:

| Source | Says off when |
|---|---|
| The register (`$YMIR_HOME/config/services.yaml`) | `expect:` is `off`, `retired`, `moved`, `removed` or `disabled` |
| The desk (`$YMIR_HOME/state/desk-switches.json`) | a service's state is `off`, `stopped`, `disabled` or `inactive` (read as Ymir's box-watch reads it) |
| This seat (`HIMINBJORG_OFF`) | the name is listed: a service, or `tunnel:<name>` for a tunnel |
| The unit itself | it exited 78, the house's "not enabled on this machine" |

A tunnel is off too when every hostname that fails it belongs to a service that is off. A hostname another row still
expects on keeps the tunnel judged. A service that is off but running is shown as up.

### What it publishes for Valaskjálf

`GET /doors/services`, `/doors/tunnels`, `/doors/host` and `/doors/memory` answer in Valaskjálf's JSON door shape
(`{number, unit, rows[{text, meta, tone, act}]}`). `bin/door.sh services|tunnels|host|memory` gives the same as a command, for
the hall's `VALASKJALF_DOOR_<ID>` seam. A reading the tower could not take answers 503 with the reason, never a zero.

### Memory: read from box-watch, never sampled here

There is one collector. Ymir's box-watch samples memory, swap and CPU of every house program, unit and container into
`<home>/state/ward/mem-ledger.jsonl`, and judges it (leak, budget, idle-burn, swap-held) in `mem-ledger-state.json`.
The tower reads those two files and publishes them as `/doors/memory` (and `/api/memory`): per seat, the top programs by
memory plus swap, each with its trend over the window. It reads only what was appended since its last read.

- No ledger on this seat: the door answers 503 `unmeasured: …`, never an empty calm.
- A box-watch signal in red is red here. A signal box-watch keeps quiet because the operator switched the service off is
  shown and never red.
- The tower does not ring memory signals. Box-watch already rang each one once.

| Setting | Default | Means |
|---|---|---|
| `HIMINBJORG_MEM_LEDGER` | `<home>/state/ward/mem-ledger.jsonl` | The ledger (`BOX_LEDGER_DIR` is honoured as box-watch reads it) |
| `HIMINBJORG_MEM_TREND_HOURS` | `6` | The window a trend is measured over |
| `HIMINBJORG_MEM_TOP` | `8` | Programs shown per seat (every red one is shown as well) |
| `HIMINBJORG_MEM_STALE_MINUTES` | `20` | A last sample older than this is called stale |
| `HIMINBJORG_MEM_TAIL_BYTES` | `4194304` | How much of the ledger the first read takes |

The server answers `GET /api/health`, `/api/ward`, `/api/house`, `/api/watch` and `/api/memory` on loopback only. It refuses any other address
unless `HIMINBJORG_ALLOW_WIDE_BIND=1` is set on purpose, and no tunnel may point at it.

## The gates

Every commit, push and pull request is judged by `bin/gates/run-gates.sh`, using Ymir's own wards copied byte for
byte (`VENDORED`).

| Gate | Refuses |
|---|---|
| `secret-guard.sh` and gitleaks | a key or token shape, a private env file |
| `public-guard.py` | a personal mailbox, a private address, a fleet host, a word the operator declared his own |
| `private-guard.py` | a path into the operator's home, protected material |
| `identity-guard.sh` and `pr-identity-guard.sh` | a personal mailbox as a commit's author, or in a pull request |
| `vault-guard.sh` and `secrets-plaintext-guard.sh` | a copy of a vault file, a secrets shelf in the clear |

Seat the hooks with `bin/gates/install-hooks.sh`. `bash tests/gates.test.sh` proves each gate refuses a planted fault,
and `bun test tests` tests the server. Agents read `AGENTS.md`.

## History

The panel and the door prober left Ymir with their history (`ui/src/Ward.tsx`, `bin/house-status.sh`, cut with
`git filter-repo`). The ward reader was a function in Hlidskjalf's server and arrives as `server/ward.ts`.
