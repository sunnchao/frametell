// The styles the panel offers. Five are built in: STYLES, written by hand, and the ones every release checks end to end.
// Every other style is a pack shipped beside them in engine/styles/<id>, whose meta.json holds its names, its one-line
// summary, its colours and its tier. Reading the packs rather than listing them by hand is what lets a style with no
// more than a folder (ported from a style library, or written for a film) appear in the panel without a code change.
import fs from 'node:fs';
import path from 'node:path';
import { STYLES } from '@frametell/agent';
import { ENGINE_DIR } from '@frametell/engine/tools/project.mjs';
import type { StyleInfo } from './types.js';

/** the fields of a pack's meta.json the panel reads; every one is optional and untrusted (a hand-edited file) */
interface Meta {
  id?: unknown; tier?: unknown; hidden?: unknown; poster?: unknown; loop?: unknown;
  name?: { zh?: unknown; en?: unknown };
  tagline?: { zh?: unknown; en?: unknown };
  swatch?: unknown;
}

const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const colour = (v: unknown): string | undefined => (typeof v === 'string' && /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v.trim()) ? v.trim() : undefined);
const tier = (v: unknown): StyleInfo['tier'] => (v === 'free' || v === 'member' ? v : undefined);

/** one pack (stylesDir/<id>) as the panel shows it; undefined for a folder that is not a style the engine can draw
 *  (no style.js), that keeps no meta.json (the built-in five), or that hides itself */
function pack(id: string, stylesDir: string): StyleInfo | undefined {
  const dir = path.join(stylesDir, id);
  if (!fs.existsSync(path.join(dir, 'style.js'))) return undefined;
  let meta: Meta;
  try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as Meta; } catch { return undefined; }
  if (meta.hidden === true) return undefined;
  const names = { zh: text(meta.name?.zh), en: text(meta.name?.en) };
  const lines = { zh: text(meta.tagline?.zh), en: text(meta.tagline?.en) };
  const i18n: NonNullable<StyleInfo['i18n']> = {};
  for (const l of ['zh', 'en'] as const) if (names[l]) i18n[l] = { name: names[l]!, summary: lines[l] ?? '' };
  const swatch = Array.isArray(meta.swatch) ? meta.swatch.map(colour).filter((c): c is string => !!c).slice(0, 6) : [];
  const poster = text(meta.poster), loop = text(meta.loop);
  return {
    id,
    name: names.en ?? names.zh ?? id,
    summary: lines.en ?? lines.zh ?? '',
    ...(swatch.length ? { swatch } : {}),
    ...(tier(meta.tier) ? { tier: tier(meta.tier) } : {}),
    ...(poster ? { poster } : {}),
    ...(loop ? { loop } : {}),
    ...(Object.keys(i18n).length ? { i18n } : {}),
  };
}

/** Every style the panel offers: the built-in five first, in their order (they are the ones every release checks), then
 *  each style pack in engine/styles/, the ones with a worked example first (a page agent learns its style from it). */
export function styleCatalog(stylesDir: string = path.join(ENGINE_DIR, 'styles')): StyleInfo[] {
  const builtIn: StyleInfo[] = STYLES.map((s) => ({ id: s.id, name: s.name, summary: s.summary }));
  const seen = new Set(builtIn.map((s) => s.id));
  let dirs: string[] = [];
  try {
    dirs = fs.readdirSync(stylesDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith('_'))
      .map((d) => d.name);
  } catch { /* an engine without its styles: the built-in five still show */ }
  const packs = dirs.filter((id) => !seen.has(id)).map((id) => pack(id, stylesDir)).filter((s): s is StyleInfo => !!s);
  // a style with an example project has a worked example in every page agent's prompt and a regression test: offer those first
  const tested = (s: StyleInfo) => (fs.existsSync(path.join(stylesDir, s.id, 'example', 'script.js')) ? 0 : 1);
  packs.sort((a, b) => tested(a) - tested(b) || a.id.localeCompare(b.id));
  return [...builtIn, ...packs];
}
