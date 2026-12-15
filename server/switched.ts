// The desk's switch (Gimlé's `gimle-svc stop NAME`) is the operator's word: a service switched off there is OFF,
// not down. gimle-svc leaves a mark per service in its switch dir (GIMLE_SWITCH_DIR, else
// ~/.local/state/gimle/switched-off/<name>) and removes it on start. The desk's list (GIMLE_SERVICES_FILE, else
// $YMIR_HOME/config/gimle/services.yaml) says which units and containers each name is. This reads both and answers
// the units and containers the operator switched off, so the tower neither shows them down nor rings for them.
// (the operator, 2026-12-13: "if i turn off anything from gimle's ui it should not be an alarm".)
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** Pure: the units, containers and public hosts of the marked names, from the desk list's text. */
export function switchedOffParts(listText: string, marked: Set<string>): Set<string> {
  const out = new Set<string>();
  if (!marked.size) return out;
  for (const line of listText.split('\n')) {
    const m = line.match(/\bname:\s*["']?([A-Za-z0-9_-]+)["']?\s*[,}]/);
    if (!m || !marked.has(m[1])) continue;
    for (const u of line.matchAll(/[A-Za-z0-9_.@-]+\.service\b/g)) out.add(u[0]);
    const url = line.match(/\burl:\s*["']?https?:\/\/([A-Za-z0-9.-]+)/);   // a register row may name only its host
    if (url) out.add(url[1].toLowerCase());
    const boxes = line.match(/\bcontainers:\s*\[([^\]]*)\]/);
    if (boxes) for (const b of boxes[1].split(',')) { const n = b.trim().replace(/^["']|["']$/g, ''); if (n) out.add(n); }
  }
  return out;
}

export function deskSwitchedOff(home: string): Set<string> {
  const dir = process.env.GIMLE_SWITCH_DIR || join(homedir(), '.local/state/gimle/switched-off');
  let marked: Set<string>;
  try { marked = new Set(readdirSync(dir).filter((n) => /^[A-Za-z0-9_-]+$/.test(n))); } catch { return new Set(); }
  const list = process.env.GIMLE_SERVICES_FILE || (home ? join(home, 'config/gimle/services.yaml') : '');
  let text = '';
  try { text = list ? readFileSync(list, 'utf8') : ''; } catch { return new Set(); }
  return switchedOffParts(text, marked);
}
