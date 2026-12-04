// Structured decisions: one stable, human-readable line per decision, parseable by the CLI.
//   - D1 [active] 2026-12-04 | Use X for Y | why: reason | supersedes: D0 | anchors: src/a.ts, src/b.ts | head: 1a2b3c4
//   - D0 [superseded] 2026-11-30 | Use Z | why: too slow | superseded-by: D1
// Shared entries use ids S1, S2... and may carry `affects: a, b`. Old free-form handoffs simply have no such lines
// ("unstructured"): they are never checked for staleness.

export type DecisionStatus = 'active' | 'superseded' | 'rejected';

export interface Decision {
  id: string;
  status: DecisionStatus;
  date: string; // YYYY-MM-DD
  text: string;
  why?: string;
  supersedes: string[]; // ids in the same file or <slug>#<id>
  supersededBy: string[];
  anchors: string[]; // relative file paths
  head?: string; // git HEAD sha at save time
  affects: string[];
}

const LINE = /^\s*-\s+([DS]\d+)\s+\[(active|superseded|rejected)\]\s+(\d{4}-\d{2}-\d{2})\s+\|\s+(.*?)\s*$/;
const LINK = /^([a-z0-9][a-z0-9._-]{0,79}#)?[DS]\d+$/;
const SHA = /^[0-9a-f]{7,40}$/;
const SEP = ' | ';

const list = (v: string): string[] =>
  v
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);

/** A path usable as an anchor: relative, no "..", no leading "-", no control characters. */
export function isSafeAnchor(p: string): boolean {
  return p.length > 0 && p.length <= 300 && !p.startsWith('-') && !p.startsWith('/') && !/^[a-zA-Z]:/.test(p) && !/[\u0000-\u001f]/.test(p) && !p.split(/[\\/]/).includes('..');
}

export function parseDecisionLine(line: string): Decision | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const [text, ...rest] = m[4].split(SEP);
  const d: Decision = { id: m[1], status: m[2] as DecisionStatus, date: m[3], text: text.trim(), supersedes: [], supersededBy: [], anchors: [], affects: [] };
  for (const seg of rest) {
    const i = seg.indexOf(':');
    if (i < 0) continue;
    const key = seg.slice(0, i).trim();
    const val = seg.slice(i + 1).trim();
    if (key === 'why') d.why = val;
    else if (key === 'supersedes') d.supersedes = list(val).filter((x) => LINK.test(x));
    else if (key === 'superseded-by') d.supersededBy = list(val).filter((x) => LINK.test(x));
    else if (key === 'anchors') d.anchors = list(val).filter(isSafeAnchor);
    else if (key === 'head') d.head = SHA.test(val) ? val : undefined;
    else if (key === 'affects') d.affects = list(val);
    // unknown keys are ignored so the format can grow
  }
  return d;
}

export interface ParsedDecisions {
  structured: boolean; // at least one decision line found
  decisions: Decision[];
}

export function parseDecisions(text: string): ParsedDecisions {
  const decisions: Decision[] = [];
  for (const line of text.split(/\r?\n/)) {
    const d = parseDecisionLine(line);
    if (d) decisions.push(d);
  }
  return { structured: decisions.length > 0, decisions };
}

const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').split(SEP).join(' / ').trim();

/** Formats one decision as a single line. Superseded/rejected decisions are kept short: no anchors, only why + links. */
export function formatDecision(d: Decision): string {
  const parts = [`${d.id} [${d.status}] ${d.date}`, clean(d.text)];
  if (d.why) parts.push(`why: ${clean(d.why)}`);
  if (d.supersedes.length) parts.push(`supersedes: ${d.supersedes.join(', ')}`);
  if (d.supersededBy.length) parts.push(`superseded-by: ${d.supersededBy.join(', ')}`);
  if (d.affects.length) parts.push(`affects: ${d.affects.map(clean).join(', ')}`);
  if (d.status === 'active') {
    if (d.anchors.length) parts.push(`anchors: ${d.anchors.filter(isSafeAnchor).join(', ')}`);
    if (d.head && SHA.test(d.head)) parts.push(`head: ${d.head}`);
  }
  return `- ${parts.join(SEP)}`;
}

/** Distinct anchor files of ACTIVE decisions (what INDEX.md counts as "anchors"). */
export function activeAnchors(ds: Decision[]): string[] {
  return [...new Set(ds.filter((d) => d.status === 'active').flatMap((d) => d.anchors))];
}

/** True when the file has structured decisions and none of them is still active (fully superseded/rejected). */
export function fullySuperseded(p: ParsedDecisions): boolean {
  return p.structured && p.decisions.every((d) => d.status !== 'active');
}
