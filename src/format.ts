/**
 * Pure formatters for the read side (recall + load_memory + load_model). No DB, no network —
 * unit-testable in isolation. These shape the text blocks the agent reads, and
 * carry the confidence-tier convention the `instructions` field explains.
 */
import type { ModelRow, ObservationRow, SummaryRow, ObservationMatch } from './memory-do.js';
import { byLine } from './agents.js';
import { localDate, localStamp } from './time.js';

const DAY_MS = 86_400_000;


/** Compact char counts for compression labels: 612, 1.0K, 61K. */
function fmtChars(n: number): string {
  if (n < 1000) return String(n);
  const k = n / 1000;
  return k >= 10 ? `${Math.round(k)}K` : `${k.toFixed(1)}K`;
}

/**
 * Confidence metadata for a model view: how much backs it and how fresh it is.
 * Ported from Glopus router.ts formatConfidenceMeta.
 *   [client-cristi · 12 obs · spans 3mo · latest 2026-05-20 (2d ago)]
 */
export function formatConfidenceMeta(
  name: string,
  conf: { obsCount: number; earliest: number | null; latest: number | null },
  now: number = Date.now(),
  tz = 'UTC',
): string {
  if (conf.obsCount === 0 || conf.latest === null || conf.earliest === null) return `[${name} · 0 obs]`;
  const latestDate = localDate(conf.latest, tz);
  const daysSinceLatest = Math.floor((now - conf.latest) / DAY_MS);
  const spanDays = Math.floor((conf.latest - conf.earliest) / DAY_MS);
  const spanLabel = spanDays >= 60 ? `${Math.round(spanDays / 30)}mo` : spanDays >= 2 ? `${spanDays}d` : 'today';
  const recency = daysSinceLatest === 0 ? 'today' : daysSinceLatest === 1 ? 'yesterday' : `${daysSinceLatest}d ago`;
  return `[${name} · ${conf.obsCount} obs · spans ${spanLabel} · latest ${latestDate} (${recency})]`;
}

/** Label for a match: observations by date, summaries by range and tier. */
function matchLabel(m: ObservationMatch, tz: string, me?: string): string {
  if (m.kind === 'summary') {
    const start = m.startTimestamp ?? m.timestamp;
    const a = localDate(start, tz), b = localDate(m.timestamp, tz);
    const range = a === b ? b : `${a}–${b}`;
    const backing = m.obsCount ? ` · ${m.obsCount} obs` : '';
    return `[${range} · summary tier ${m.tier ?? 0}${backing}]`;
  }
  return `[${localDate(m.timestamp, m.tz ?? tz)}${byLine(m.agent, me)}]`;
}

/** Raw recall results — numbered, dated, best first. Observations are receipts, summaries are arcs. Agent synthesizes. */
export function formatRecall(matches: ObservationMatch[], tz = 'UTC', me?: string): string {
  if (matches.length === 0) return 'No relevant memories found.';
  return matches.map((m, i) => `[${i + 1}] ${matchLabel(m, tz, me)} ${m.text}`).join('\n\n');
}

/**
 * Recency-first recent notes — the short-term continuity substitute. Caps by
 * character budget so a busy stretch can't blow the context window.
 */
export function formatRecentNotes(obs: ObservationRow[], capChars = 6000, tz = 'UTC', me?: string): string {
  if (obs.length === 0) return '';
  const lines: string[] = [];
  let used = 0;
  for (const o of obs) {
    const line = `- [${localStamp(o.timestamp, o.tz ?? tz)}${byLine(o.agent, me)}] ${o.text}`;
    if (used + line.length > capChars && lines.length > 0) break;
    lines.push(line);
    used += line.length + 1;
  }
  return lines.join('\n');
}

/**
 * A model view: description + confidence, then the pyramid COVER — summaries
 * not yet rolled into a higher one — oldest first with tier (depth) and date
 * range on each, then the unsummarized tail verbatim (oldest→newest). Reading
 * the cover oldest-first gives old arcs at high tiers and progressively finer
 * recent summaries: the resolution gradient. The caller passes only the
 * UNSUMMARIZED tail as recentObs — observations a summary already covers must
 * not reappear verbatim, or the view carries the same history twice. With no
 * summaries yet the view degrades to recent observations alone, which is correct.
 */
export function formatModelView(
  model: ModelRow,
  conf: { obsCount: number; earliest: number | null; latest: number | null },
  summaries: SummaryRow[],
  recentObs: ObservationRow[],
  now: number = Date.now(),
  tz = 'UTC',
  me?: string,
): string {
  const parts: string[] = [];
  parts.push(`## ${model.name} — ${model.description ?? ''}`.trimEnd());
  parts.push(formatConfidenceMeta(model.name, conf, now, tz));
  // Chronological by start (ties: higher tier first), then recent verbatim notes.
  // Ramp rows (already covered by a tile above) say so, so the overlap is explicit.
  // Label carries the TRANSITIVE backing (raw observations and their chars,
  // through all tiers) plus the summary's own length — the compression ratio
  // at a glance. Direct source counts are useless above tier 0 (always the
  // fan-in); what calibrates confidence is how much was compressed away.
  for (const s of [...summaries].sort((a, b) => a.startTimestamp - b.startTimestamp || b.tier - a.tier)) {
    const covered = s.covered ? ' · finer view of a period summarized above' : '';
    parts.push(`\n[tier ${s.tier} · ${s.obsCount} obs · ${fmtChars(s.sourceChars)}→${fmtChars(s.text.length)} chars · ${localDate(s.startTimestamp, tz)}–${localDate(s.endTimestamp, tz)}${covered}]\n${s.text}`);
  }
  if (recentObs.length > 0) {
    const ordered = [...recentObs].sort((a, b) => a.timestamp - b.timestamp); // oldest→newest
    parts.push('\nRecent notes (verbatim):');
    for (const o of ordered) parts.push(`- [${localStamp(o.timestamp, o.tz ?? tz)}${byLine(o.agent, me)}${o.covered ? ' · also summarized above' : ''}] ${o.text}`);
  }
  return parts.join('\n');
}

/**
 * The model index — every active model, for agent-as-router picks. With
 * `activity`, each line ends in its note count and newest note date, so a
 * stale description (says "active", last note four months ago) shows itself.
 */
export function formatModelIndex(
  models: ModelRow[],
  activity?: Map<string, { obsCount: number; latest: number | null }>,
  tz = 'UTC',
  skills: ReadonlySet<string> = new Set(),
): string {
  if (models.length === 0) return '';
  const sorted = [...models].sort((a, b) => a.name.localeCompare(b.name));
  const meta = (m: ModelRow): string => {
    if (!activity) return '';
    const a = activity.get(m.id);
    if (!a || a.obsCount === 0 || a.latest === null) return ' [no notes yet]';
    return ` [${a.obsCount} obs · last ${localDate(a.latest, tz)}]`;
  };
  const lines = sorted.map(m => `- ${m.name}: ${m.description ?? ''}`.trimEnd() + (skills.has(m.id) ? ' [skill]' : '') + meta(m));
  const legend = activity
    ? ' Brackets show how many notes back each model and when the newest was written; an old date means its description may be out of date.'
    : '';
  const skillLegend = skills.size > 0 ? ' [skill] marks a model with a skill page: load it before doing that kind of work, and follow the page.' : '';
  return `# Model index\n_The mental models available. Pass any of these names to load_model to pull its view.${legend}${skillLegend}_\n\n${lines.join('\n')}`;
}
