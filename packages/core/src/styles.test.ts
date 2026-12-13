// The panel's style catalog: the built-in five, and every style pack shipped with the engine.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { STYLES } from '@frametell/agent';
import { ENGINE_DIR } from '@frametell/engine/tools/project.mjs';
import { styleCatalog } from './styles.js';

const HEX = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i;
const styleDirs = () => fs.readdirSync(path.join(ENGINE_DIR, 'styles'), { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('_')).map((d) => d.name);

test('the built-in styles come first, in their order', () => {
  assert.deepEqual(styleCatalog().slice(0, STYLES.length).map((s) => s.id), STYLES.map((s) => s.id));
});

test('every style pack with a meta.json is offered, under its own names and colours', () => {
  const styles = styleCatalog();
  const byId = new Map(styles.map((s) => [s.id, s]));
  for (const id of styleDirs()) {
    const dir = path.join(ENGINE_DIR, 'styles', id);
    const metaFile = path.join(dir, 'meta.json');
    // only a folder the engine can draw in, that keeps a meta.json, is a pack the panel offers
    if (!fs.existsSync(path.join(dir, 'style.js')) || !fs.existsSync(metaFile)) continue;
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    if (meta.hidden === true) continue;
    const s = byId.get(id);
    assert.ok(s, `${id} is missing from the catalog`);
    assert.ok(s!.name.trim(), `${id} needs a name`);
    if (meta.name?.zh) assert.equal(s!.i18n?.zh?.name, meta.name.zh);
    if (meta.name?.en) assert.equal(s!.i18n?.en?.name, meta.name.en);
    assert.ok((s!.i18n?.zh?.summary ?? s!.i18n?.en?.summary ?? s!.summary).length > 0, `${id} needs a one-line summary`);
    for (const c of s!.swatch ?? []) assert.match(c, HEX, `${id} has a colour that is not a hex value`);
  }
});

test('the catalog is one entry per style, and includes the built-in five', () => {
  const ids = styleCatalog().map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, 'a style is listed twice');
  assert.ok(ids.length >= STYLES.length, 'the built-in styles are always offered');
});

test('style packs on disk are loaded with their metadata, sorted by example first, and filtered cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-styles-'));
  try {
    const put = (id: string, meta: Record<string, unknown>, withExample = false) => {
      const dir = path.join(tmpDir, id);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'style.js'), `window.STYLE = { id: '${id}' };`);
      fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(meta));
      if (withExample) {
        fs.mkdirSync(path.join(dir, 'example'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'example', 'script.js'), '');
      }
    };
    put('alpha-pack', {
      name: { zh: '阿尔法', en: 'Alpha' },
      tagline: { zh: '中文简介', en: 'English summary' },
      swatch: ['#112233', '#AABBCC'],
      tier: 'member',
    });
    put('zeta-example', {
      name: { zh: '泽塔', en: 'Zeta' },
      tagline: { zh: '带示例', en: 'With example' },
    }, true);
    put('secret-pack', { hidden: true, name: { en: 'Hidden' }, tagline: { en: 'Hidden' } });
    put('_test-pack', { name: { en: 'Internal' }, tagline: { en: 'Internal' } });
    put('whiteboard', { name: { en: 'Duplicate Whiteboard' }, tagline: { en: 'Should dedupe' } });

    const catalog = styleCatalog(tmpDir);
    const ids = catalog.map((s) => s.id);
    assert.deepEqual(ids.slice(0, STYLES.length), STYLES.map((s) => s.id));
    assert.deepEqual(ids.slice(STYLES.length), ['zeta-example', 'alpha-pack']);

    const alpha = catalog.find((s) => s.id === 'alpha-pack')!;
    assert.equal(alpha.name, 'Alpha');
    assert.equal(alpha.summary, 'English summary');
    assert.deepEqual(alpha.i18n, {
      zh: { name: '阿尔法', summary: '中文简介' },
      en: { name: 'Alpha', summary: 'English summary' },
    });
    assert.deepEqual(alpha.swatch, ['#112233', '#AABBCC']);
    assert.equal(alpha.tier, 'member');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
