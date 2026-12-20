/**
 * import/manifest.ts - Claude's data export arrives as a manifest: a JSON file listing one
 * one-time download link per part (conversations, projects, artifacts, Claude Code sessions,
 * metadata). Only the conversations part matters for the import. Its exact shape isn't
 * documented, so this walks the whole JSON for download links and names each by the file
 * name or label found next to it. Pure, used by the import page in the browser.
 */

export interface ManifestLink { url: string; name: string; conversations: boolean }

const LINK = /^https:\/\/claude\.ai\/export\//;

/** The download links in a Claude export manifest, conversations first. */
export function manifestLinks(data: unknown): ManifestLink[] {
  const out: ManifestLink[] = [];
  const seen = new Set<string>();
  const visit = (v: unknown, hint: string) => {
    if (typeof v === 'string') {
      if (LINK.test(v) && !seen.has(v)) { seen.add(v); out.push({ url: v, name: hint, conversations: /conversation/i.test(hint) }); }
      return;
    }
    if (Array.isArray(v)) { v.forEach((x) => visit(x, hint)); return; }
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      // A name for the links in this object: a file name or label beside them, else the key.
      const label = ['filename', 'file_name', 'name', 'file', 'path', 'part', 'type', 'label']
        .map((k) => o[k]).find((x): x is string => typeof x === 'string' && !LINK.test(x));
      for (const [k, x] of Object.entries(o)) visit(x, label ?? (typeof x === 'string' ? hint || k : k));
    }
  };
  visit(data, '');
  for (const l of out) if (!l.name) l.name = 'download';
  return out.sort((a, b) => Number(b.conversations) - Number(a.conversations));
}
