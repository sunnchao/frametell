import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { withDefaults, type Config, type ConfigStore } from './config.js';
import { projectFolderName } from './runner.js';
import { Studio } from './studio.js';
import type { LoggedEvent, NewProjectInput } from './types.js';

/** settings a host keeps itself (in memory here) instead of a config.json */
function memoryConfig(initial: Partial<Config> = {}): ConfigStore & { saved: Config[] } {
  let c = withDefaults(initial);
  const saved: Config[] = [];
  return { saved, load: () => structuredClone(c), save(next) { c = structuredClone(next); saved.push(next); } };
}

test('a Studio keeps its projects and settings where it is told', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-studio-'));
  try {
    const config = memoryConfig({ keys: { anthropic: 'sk-ant-0123456789abcdef' }, defaults: { style: 'chalkboard' } as Config['defaults'] });
    const studio = new Studio({ dataDir, config });
    assert.equal(studio.projectsDir, path.join(dataDir, 'projects'));
    assert.deepEqual(studio.projects(), []);
    // settings come from the host's store, masked as always, and changes go back to it, not to a file
    assert.equal(studio.settings().keys.anthropic, 'sk-ant-0…cdef');
    assert.equal(studio.settings().defaults.style, 'chalkboard');
    studio.updateSettings({ defaults: { durationSec: 90 } as Config['defaults'] });
    assert.equal(config.saved.at(-1)?.defaults.durationSec, 90);
    assert.equal(fs.existsSync(path.join(dataDir, 'config.json')), false);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('two Studios in one process do not see each other', () => {
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-b-'));
  try {
    const one = new Studio({ dataDir: a, config: memoryConfig({ keys: { anthropic: 'sk-ant-aaaaaaaaaaaaaaaa' } }) });
    const two = new Studio({ dataDir: b, config: memoryConfig() });
    // a project made by hand in one Studio's data dir, the way Projects.create lays it out
    const dir = path.join(a, 'projects', '2026-10-11-abc123');
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id: '2026-10-11-abc123', title: 'A', style: 'whiteboard', durationSec: 60, model: 'anthropic/x', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    assert.deepEqual(one.projects().map((p) => p.id), ['2026-10-11-abc123']);
    assert.deepEqual(two.projects(), []);
    assert.throws(() => two.project('2026-10-11-abc123'));
    assert.equal(two.settings().keys.anthropic, undefined);
  } finally { for (const d of [a, b]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('the working folder can be chosen: the films move there and back, and a film being made stops the change', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-work-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-work-chosen-'));
  try {
    const config = memoryConfig();
    const studio = new Studio({ dataDir, config, linkProjects: false });
    const now = new Date().toISOString();
    const make = (root: string, id: string) => {
      const dir = path.join(root, id);
      fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'anthropic/x', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
      return dir;
    };
    const film = make(path.join(dataDir, 'projects'), '2026-10-13-film');
    // a film being made (held by another live process: this test's parent) keeps the folder where it is
    fs.writeFileSync(path.join(film, '.studio', 'run.lock'), String(process.ppid));
    assert.throws(() => studio.updateSettings({ workDir: work }), /正在制作|being made/);
    assert.equal(studio.projectsDir, path.join(dataDir, 'projects'));
    fs.rmSync(path.join(film, '.studio', 'run.lock'));
    // the chosen folder: the film moves there, and the setting says so
    const s = studio.updateSettings({ workDir: work });
    assert.equal(studio.projectsDir, work);
    assert.equal(s.workDir, work);
    assert.equal(s.projectsDir, work);
    assert.deepEqual(studio.projects().map((p) => p.id), ['2026-10-13-film']);
    assert.equal(fs.existsSync(path.join(work, '2026-10-13-film', '.studio', 'project.json')), true);
    assert.equal(fs.existsSync(path.join(dataDir, 'projects', '2026-10-13-film')), false);
    // a new Studio opens the films where the setting says
    const again = new Studio({ dataDir, config, linkProjects: false });
    assert.deepEqual(again.projects().map((p) => p.id), ['2026-10-13-film']);
    // back to the default folder, films and all
    again.updateSettings({ workDir: '' });
    assert.equal(again.projectsDir, path.join(dataDir, 'projects'));
    assert.equal(fs.existsSync(path.join(dataDir, 'projects', '2026-10-13-film', '.studio', 'project.json')), true);
    // a film of the same name already there: the change is refused and nothing moves
    make(work, '2026-10-13-film');
    assert.throws(() => again.updateSettings({ workDir: work }), /同名的作品|already holds/);
    assert.equal(again.projectsDir, path.join(dataDir, 'projects'));
    assert.equal(fs.existsSync(path.join(dataDir, 'projects', '2026-10-13-film', '.studio', 'project.json')), true);
  } finally { for (const d of [dataDir, work]) fs.rmSync(d, { recursive: true, force: true }); }
});

test('a film\'s folder name is its day and title, made safe for every file system', () => {
  assert.equal(projectFolderName('潮汐 第一集', '2026-10-13T08:00:00Z'), '2026-10-13 潮汐 第一集');
  // the characters Windows and macOS refuse become spaces, then every run of spaces becomes one
  assert.equal(projectFolderName('  a/b:c*? "d" <e>|\\f  ', '2026-10-13T23:30:00Z'), '2026-10-13 a b c d e f');
  // a name cannot end in a dot, and a title of nothing still gives a folder
  assert.equal(projectFolderName('dots... ', '2026-10-13T08:00:00Z'), '2026-10-13 dots');
  assert.match(projectFolderName('   ', '2026-10-13T08:00:00Z'), /^2026-10-13 .+$/);
  assert.match(projectFolderName('///', '2026-10-13T08:00:00Z'), /^2026-10-13 .+$/);
  // 60 characters at most, whole ones: an emoji is never cut in half
  const long = projectFolderName('😀'.repeat(70), '2026-10-13T08:00:00Z');
  assert.equal([...long.slice(11)].length, 60);
  assert.equal(/[\uD800-\uDBFF]$/.test(long), false);
  // a day that cannot be read is today's
  assert.match(projectFolderName('Tides', 'not a date'), /^\d{4}-\d{2}-\d{2} Tides$/);
});

test('a new film lives in a folder named after it; a second of the same name gets (2); old folders tidy up in place', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-folders-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'anthropic/x' } as Config['defaults'] }), linkProjects: false });
    const day = new Date().toISOString().slice(0, 10);
    const a = studio.createProject({ topic: 'tides', title: '潮汐: 第一集' }, [], { start: false });
    const b = studio.createProject({ topic: 'tides', title: '潮汐: 第一集' }, [], { start: false });
    assert.equal(path.basename(studio.projectDir(a.id)), `${day} 潮汐 第一集`);
    assert.equal(path.basename(studio.projectDir(b.id)), `${day} 潮汐 第一集 (2)`);
    assert.notEqual(a.id, b.id);
    // the id is still the film's, whatever its folder is called
    assert.equal(JSON.parse(fs.readFileSync(path.join(studio.projectDir(a.id), '.studio', 'project.json'), 'utf8')).id, a.id);
    assert.deepEqual(studio.projects().map((p) => p.id).sort(), [a.id, b.id].sort());
    assert.equal(studio.tidyFolders().renamed, 0);

    // a film made before readable names: its folder is its id, and tidying renames it to its day and title
    const legacy = path.join(studio.projectsDir, '2026-10-11-abc123');
    fs.mkdirSync(path.join(legacy, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(legacy, '.studio', 'project.json'), JSON.stringify({ id: '2026-10-11-abc123', title: '旧片: 上', style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: '2026-10-11T04:00:00.000Z', updatedAt: '2026-10-11T04:00:00.000Z' }));
    assert.deepEqual(studio.tidyFolders(), { renamed: 1, skipped: 0, failed: 0 });
    assert.equal(path.basename(studio.projectDir('2026-10-11-abc123')), '2026-10-11 旧片 上');
    assert.equal(fs.existsSync(legacy), false);
    assert.equal(studio.project('2026-10-11-abc123').title, '旧片: 上');
    // nothing left to do
    assert.deepEqual(studio.tidyFolders(), { renamed: 0, skipped: 0, failed: 0 });

    // a film being made keeps its old folder until it is done
    const busy = path.join(studio.projectsDir, '2026-10-12-def456');
    fs.mkdirSync(path.join(busy, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(busy, '.studio', 'project.json'), JSON.stringify({ id: '2026-10-12-def456', title: '正在画的', style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: '2026-10-12T04:00:00.000Z', updatedAt: '2026-10-12T04:00:00.000Z' }));
    fs.writeFileSync(path.join(busy, '.studio', 'run.lock'), String(process.ppid));
    assert.deepEqual(studio.tidyFolders(), { renamed: 0, skipped: 1, failed: 0 });
    assert.equal(fs.existsSync(busy), true);
    assert.equal(path.basename(studio.projectDir('2026-10-12-def456')), '2026-10-12-def456');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a project can be deleted, but not while another process is making it, and only by its own id', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-delete-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const now = new Date().toISOString();
    const make = (id: string) => {
      const dir = path.join(dataDir, 'projects', id);
      fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'anthropic/x', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
      return dir;
    };
    const kept = make('2026-10-12-keep'), gone = make('2026-10-12-gone');
    studio.deleteProject('2026-10-12-gone');
    assert.equal(fs.existsSync(gone), false);
    assert.deepEqual(studio.projects().map((p) => p.id), ['2026-10-12-keep']);
    assert.throws(() => studio.deleteProject('2026-10-12-gone'));
    assert.throws(() => studio.deleteProject('..'));
    // a run held by another live process (this test's parent stands in for it)
    fs.writeFileSync(path.join(kept, '.studio', 'run.lock'), String(process.ppid));
    assert.throws(() => studio.deleteProject('2026-10-12-keep'), /Stop it|先停下/);
    assert.equal(fs.existsSync(kept), true);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('after a restart, a run cut short is picked up again, a paused one is left alone', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-resume-'));
  try {
    const now = new Date().toISOString();
    const make = (id: string, ...after: object[]) => {
      const dir = path.join(dataDir, 'projects', id);
      fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
      fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
      fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'pages' }));
      fs.writeFileSync(path.join(dir, '.studio', 'events.jsonl'), [{ type: 'stage', stage: 'pages', status: 'start' }, ...after].map((e, i) => JSON.stringify({ ...e, seq: i + 1, at: i + 1 })).join('\n') + '\n');
    };
    make('2026-10-12-cut000000001', { type: 'agent', session: 'page-p01', event: { type: 'text', text: '…' } });
    make('2026-10-12-paused0000001', { type: 'paused', reason: 'user', stage: 'pages' });
    // paused, with pages that wound down after it (seen on a deploy: such a film went on by itself)
    make('2026-10-12-paused0000002', { type: 'paused', reason: 'user', stage: 'pages' }, { type: 'page', id: 'p04', status: 'checking', round: 2, issues: [] });
    const studio = new Studio({ dataDir, config: memoryConfig() });
    assert.deepEqual(studio.resumeInterrupted(), ['2026-10-12-cut000000001']);
    // it tried to continue (and, with no model here, stopped with an error rather than staying silently paused)
    await new Promise((r) => setTimeout(r, 200));
    const log = fs.readFileSync(path.join(dataDir, 'projects', '2026-10-12-cut000000001', '.studio', 'events.jsonl'), 'utf8');
    assert.match(log, /"reason":"interrupted"/);
    assert.match(log, /"type":"error"/);
    assert.deepEqual(studio.resumeInterrupted(), []);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('continuing a paused film says so at once, before the director is ready', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-continue-'));
  try {
    const id = '2026-10-12-paused0000002', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'pages' }));
    fs.writeFileSync(path.join(dir, '.studio', 'events.jsonl'), JSON.stringify({ type: 'paused', reason: 'error', stage: 'pages', seq: 1, at: 1 }) + '\n');
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const seen: string[] = [];
    const off = studio.subscribe(id, 1, (e) => seen.push(e.type));
    const started = studio.start(id);
    // before anything slow (materials, the model catalog): every client can stop showing it paused
    assert.deepEqual(seen, ['resumed']);
    await started;
    // with no model here it stops again, with the reason
    assert.deepEqual(seen, ['resumed', 'error', 'paused']);
    off();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('an ElevenLabs voice list is fetched once per key and shared, and a failed fetch is tried again', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-studio-'));
  const real = globalThis.fetch;
  let calls = 0, fail = true;
  globalThis.fetch = (async () => {
    calls++;
    if (fail) return new Response(JSON.stringify({ detail: { status: 'invalid_api_key' } }), { status: 401 });
    return new Response(JSON.stringify({ voices: [{ voice_id: 'v1', name: 'Sarah' }] }), { status: 200 });
  }) as typeof fetch;
  try {
    const a = new Studio({ dataDir, config: memoryConfig({ tts: { elevenlabs: 'sk_cache_test_key' } }) });
    const b = new Studio({ dataDir, config: memoryConfig({ tts: { elevenlabs: 'sk_cache_test_key' } }) });
    assert.equal((await a.voices()).problems?.elevenlabs?.problem, 'key');
    fail = false;
    const [x, y] = await Promise.all([a.voices(), b.voices()]);   // the failure was not kept; the two share one fetch
    assert.equal(calls, 2);
    assert.ok(x.voices.some((v) => v.id === 'v1') && y.voices.some((v) => v.id === 'v1'));
    await a.voices();
    assert.equal(calls, 2);
  } finally { globalThis.fetch = real; fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a finished film exports even when the model it was made with is gone', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-export-'));
  try {
    // made with a provider this version no longer has: drawing more would need a model, exporting does not
    const id = '2026-10-12-export0000001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'retired/gemini-3.7-flash-high', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'done' }));
    fs.writeFileSync(path.join(dir, 'script.js'), "const SCRIPT = {\n  META: { style: 'whiteboard', lang: 'zh' },\n  PAGES: [],\n};\n");
    let rendered = 0;
    const studio = new Studio({ dataDir, config: memoryConfig(), renderer: async () => { rendered++; throw new Error('rendered here'); } });
    const seen: { type: string; message?: string }[] = [];
    const off = studio.subscribe(id, 0, (e) => seen.push(e as never));
    assert.equal(studio.export(id), true);
    for (let i = 0; i < 50 && !seen.some((e) => e.type === 'error'); i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(rendered, 1);
    assert.deepEqual(seen.filter((e) => e.type === 'error').map((e) => e.message), ['rendered here']);
    assert.ok(!seen.some((e) => e.type === 'paused'));
    off();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a new film keeps its style notes and look, the look checked', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-look-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'anthropic/x' } as Config['defaults'] }) });
    const p = studio.createProject({ topic: '鲲鹏', styleNotes: '  - 留白多一点  ', look: { palette: { red: '#a8301f', nope: 'x' } } }, []);
    studio.stop(p.id);
    const meta = JSON.parse(fs.readFileSync(path.join(studio.projectDir(p.id), '.studio', 'project.json'), 'utf8'));
    assert.equal(meta.styleNotes, '- 留白多一点');
    assert.deepEqual(meta.look, { palette: { red: '#A8301F' } });
    await new Promise((r) => setTimeout(r, 50));   // the run createProject started ends before its folder goes
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a new film\'s placeholder opening speaks the film\'s language until the director writes the script', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-lang-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'anthropic/x' } as Config['defaults'] }), linkProjects: false });
    const script = (lang: 'zh' | 'en') => {
      const p = studio.createProject({ topic: 'tides', title: 'Tides', lang }, [], { start: false });
      const g: { SCRIPT?: { PAGES: { section: string; cues: (string | { t: string })[] }[] } } = {};
      new Function('globalThis', fs.readFileSync(path.join(studio.projectDir(p.id), 'script.js'), 'utf8'))(g);
      const [page] = g.SCRIPT!.PAGES;
      return [page.section, ...page.cues.map((c) => typeof c === 'string' ? c : c.t)];
    };
    assert.deepEqual(script('en'), ['Opening', 'Hi, in this one we talk about:', 'Tides.', 'Let’s start with a question.']);
    assert.deepEqual(script('zh'), ['开场', '大家好，这一篇我们来聊：', 'Tides。', '先从一个问题说起。']);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a new film keeps its brand, checked, and its files in assets/brand/: only those the brief names, under plain names', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-brand-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'anthropic/x' } as Config['defaults'] }), linkProjects: false, brand: true });
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 60 20"/>');
    const p = studio.createProject({
      topic: 'tides',
      brand: { id: 'b1', name: ' Tidewise ', tone: 'Calm.', assets: [
        { file: 'a1.svg', kind: 'logo', name: 'Logo', note: 'the logo', w: 60, h: 20, alpha: true },
        { file: '../evil.svg', kind: 'logo', name: 'x', note: '', w: 1, h: 1, alpha: true },
      ] },
    }, [], { start: false, brandFiles: [{ name: 'a1.svg', data: svg }, { name: '../evil.svg', data: svg }, { name: 'stray.png', data: svg }] });
    const dir = studio.projectDir(p.id);
    const meta = JSON.parse(fs.readFileSync(path.join(dir, '.studio', 'project.json'), 'utf8'));
    assert.deepEqual(meta.brand, { id: 'b1', name: 'Tidewise', tone: 'Calm.', assets: [{ file: 'a1.svg', kind: 'logo', name: 'Logo', note: 'the logo', w: 60, h: 20, alpha: true }] });
    assert.deepEqual(fs.readdirSync(path.join(dir, 'assets', 'brand')), ['a1.svg']);
    assert.equal(fs.existsSync(path.join(studio.projectsDir, 'evil.svg')), false);
    const plain = studio.createProject({ topic: 'tides', brand: { name: '  ', assets: [] } }, [], { start: false });
    assert.equal(plain.brand, undefined);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a Studio not opened for brands ignores a brand brief and its files', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-nobrand-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'anthropic/x' } as Config['defaults'] }), linkProjects: false });
    const p = studio.createProject({ topic: 'tides', brand: { name: 'Tidewise', assets: [{ file: 'a1.svg', kind: 'logo', name: 'Logo', note: '', w: 60, h: 20, alpha: true }] } },
      [], { start: false, brandFiles: [{ name: 'a1.svg', data: new TextEncoder().encode('<svg/>') }] });
    const dir = studio.projectDir(p.id);
    assert.equal(p.brand, undefined);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.studio', 'project.json'), 'utf8')).brand, undefined);
    assert.equal(fs.existsSync(path.join(dir, 'assets', 'brand')), false);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a run asks for its settings with its own project; everything else asks without one', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-ctx-'));
  const asked: (string | undefined)[] = [];
  const base = withDefaults({ defaults: { model: 'anthropic/claude-opus-5-5' } as Config['defaults'] });
  const config: ConfigStore = { load: (ctx) => { asked.push(ctx?.project); return structuredClone(base); }, save() {} };
  try {
    const studio = new Studio({ dataDir, config });
    const p = studio.createProject({ topic: 'tides' } as NewProjectInput, []);
    // the run starts by itself and stops at once: there is no key for its model
    for (let i = 0; i < 200 && studio.project(p.id).status === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    assert.ok(asked.includes(p.id), 'the run named its project');
    assert.ok(asked.includes(undefined), 'creating the project did not');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a preview serves only the project\'s own files and the installed engine, never a planted link', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-studio-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-outside-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const root = path.join(dataDir, 'projects', 'p1');
    fs.mkdirSync(path.join(root, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(root, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'other account');
    fs.mkdirSync(path.join(outside, 'dir'));
    fs.writeFileSync(path.join(outside, 'dir', 'a.txt'), 'x');
    // a normal file
    assert.equal(studio.projectFile('p1', 'index.html'), path.join(root, 'index.html'));
    // a link to a file outside
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    assert.equal(studio.projectFile('p1', 'leak.txt'), null);
    // a link to a folder outside
    fs.symlinkSync(path.join(outside, 'dir'), path.join(root, 'linked'));
    assert.equal(studio.projectFile('p1', 'linked/a.txt'), null);
    // the engine, through the project's real links
    const { linkProject, ENGINE_DIR } = await import('@frametell/engine/tools/project.mjs');
    linkProject(root);
    assert.ok(fs.existsSync(path.join(ENGINE_DIR, 'package.json')));
    assert.equal(studio.projectFile('p1', 'engine/package.json'), path.join(root, 'engine', 'package.json'));
    const mod = fs.readdirSync(path.join(root, 'engine_modules')).find((n) => fs.statSync(path.join(root, 'engine_modules', n)).isDirectory() && fs.existsSync(path.join(root, 'engine_modules', n, 'package.json')));
    assert.ok(mod);
    assert.ok(studio.projectFile('p1', `engine_modules/${mod}/package.json`));
    // the engine link repointed elsewhere: nothing under it is served
    fs.rmSync(path.join(root, 'engine'), { recursive: true, force: true });
    fs.symlinkSync(outside, path.join(root, 'engine'));
    assert.equal(studio.projectFile('p1', 'engine/secret.txt'), null);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

test('openProjectFile opens first and checks what it opened: a link out is refused and closed, a file of the project or the engine is served from its descriptor', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-studio-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-outside-'));
  // the open descriptors, where the system lists them (not on Windows, which has no /dev/fd)
  const fds = () => (fs.existsSync('/dev/fd') ? fs.readdirSync('/dev/fd').length : 0);
  const read = (fd: number, size: number) => { const b = Buffer.alloc(size); fs.readSync(fd, b, 0, size, 0); return b.toString(); };
  try {
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const root = path.join(dataDir, 'projects', 'p1');
    fs.mkdirSync(path.join(root, 'pages'), { recursive: true });
    fs.writeFileSync(path.join(root, 'pages', 'a.js'), 'page a');
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'other account');
    const before = fds();
    // a link out of the project (a file, a folder): null, and nothing left open
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));
    fs.symlinkSync(outside, path.join(root, 'linked'));
    assert.equal(studio.openProjectFile('p1', 'leak.txt'), null);
    assert.equal(studio.openProjectFile('p1', 'linked/secret.txt'), null);
    assert.equal(studio.openProjectFile('p1', '../../../etc/passwd'), null);
    assert.equal(studio.openProjectFile('p1', 'pages'), null);   // a folder
    // a hard link of the project's (it carries no path that could be checked)
    fs.linkSync(path.join(outside, 'secret.txt'), path.join(root, 'hard.txt'));
    assert.equal(studio.openProjectFile('p1', 'hard.txt'), null);
    assert.equal(fds(), before, 'a refused file left its descriptor open');
    // a normal file: its bytes, size and real path, from the descriptor
    const f = studio.openProjectFile('p1', 'pages/a.js')!;
    assert.ok(f);
    try {
      assert.equal(f.size, 6); assert.equal(read(f.fd, f.size), 'page a');
      assert.equal(f.path, fs.realpathSync(path.join(root, 'pages', 'a.js')));
      // the name pointed elsewhere after the open: what was opened is still what is read
      fs.renameSync(path.join(root, 'pages', 'a.js'), path.join(root, 'pages', 'old.js'));
      fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'pages', 'a.js'));
      assert.equal(read(f.fd, f.size), 'page a');
    } finally { fs.closeSync(f.fd); }
    assert.equal(studio.openProjectFile('p1', 'pages/a.js'), null);   // and asked again, the swapped link is refused
    // the engine, through the project's real links
    const { linkProject } = await import('@frametell/engine/tools/project.mjs');
    linkProject(root);
    const e = studio.openProjectFile('p1', 'engine/package.json')!;
    assert.ok(e);
    try { assert.match(read(e.fd, e.size), /"name"/); } finally { fs.closeSync(e.fd); }
    const mod = fs.readdirSync(path.join(root, 'engine_modules')).find((n) => fs.existsSync(path.join(root, 'engine_modules', n, 'package.json')));
    const m = studio.openProjectFile('p1', `engine_modules/${mod}/package.json`)!;
    assert.ok(m, 'an engine module is served (pnpm hard-links it from its store: allowed outside the project)');
    fs.closeSync(m.fd);
    // projectFile, for the callers that open later, says the same and holds nothing open
    assert.equal(studio.projectFile('p1', 'leak.txt'), null);
    assert.equal(studio.projectFile('p1', 'pages/old.js'), path.join(root, 'pages', 'old.js'));
    assert.equal(fds(), before);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

test('the preview never serves the studio\'s record, not even through a link into .studio', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-studio-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const root = path.join(dataDir, 'projects', 'p1');
    fs.mkdirSync(path.join(root, '.studio', 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(root, 'pages'));
    fs.writeFileSync(path.join(root, '.studio', 'events.jsonl'), '{"type":"user"}\n');
    fs.writeFileSync(path.join(root, '.studio', 'sessions', 'a.json'), '{}');
    fs.writeFileSync(path.join(root, 'pages', 'a.js'), 'page a');
    fs.symlinkSync('.studio', path.join(root, 's'));
    assert.equal(studio.openProjectFile('p1', 's/events.jsonl'), null);
    assert.equal(studio.openProjectFile('p1', 's/sessions/a.json'), null);
    assert.equal(studio.openProjectFile('p1', '.studio/events.jsonl'), null);
    assert.equal(studio.projectFile('p1', 's/events.jsonl'), null);
    const ok = studio.openProjectFile('p1', 'pages/a.js');
    assert.ok(ok); fs.closeSync(ok.fd);
    // the host's own read names the record explicitly
    const rec = studio.openProjectFile('p1', '.studio/events.jsonl', { record: true });
    assert.ok(rec); fs.closeSync(rec.fd);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

test('frames are cut only from a film that is a file of the project: a film named in state.json that links out is ignored', { skip: !hasFfmpeg && 'no ffmpeg' }, async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-studio-'));
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-outside-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const root = path.join(dataDir, 'projects', 'p1');
    fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
    fs.mkdirSync(path.join(root, 'out'));
    const theirs = path.join(outside, 'film-no-subtitles.mp4');
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10', '-t', '2', '-pix_fmt', 'yuv420p', theirs]);
    const state = (video: string) => fs.writeFileSync(path.join(root, '.studio', 'state.json'), JSON.stringify({ video, exported: true }));
    const cut = () => fs.existsSync(path.join(root, 'out', 'frames', '5.jpg'));
    // another account's film, by its own path and through a link in the project: never cut (the live film is tried
    // instead, and this project has no pages, so that fails)
    for (const video of [path.join(outside, 'film-with-subtitles.mp4'), path.join(root, 'out', 'film-with-subtitles.mp4')]) {
      if (video.startsWith(root)) fs.symlinkSync(theirs, path.join(root, 'out', 'film-no-subtitles.mp4'));
      state(video);
      await studio.frames('p1', [0.5]).catch(() => undefined);
      assert.equal(cut(), false, video);
    }
    // the same film as the project's own file is cut
    fs.rmSync(path.join(root, 'out', 'film-no-subtitles.mp4'));
    fs.copyFileSync(theirs, path.join(root, 'out', 'film-no-subtitles.mp4'));
    assert.deepEqual(await studio.frames('p1', [0.5]), ['out/frames/5.jpg']);
    assert.equal(cut(), true);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

test('a host hears every event of every run, with its project, and a host that throws stops nothing', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-onevent-'));
  const err = console.error;
  console.error = () => {};
  try {
    const id = '2026-10-14-cut000000001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'pages' }));
    fs.writeFileSync(path.join(dir, '.studio', 'events.jsonl'), JSON.stringify({ type: 'stage', stage: 'pages', status: 'start', seq: 1, at: 1 }) + '\n');
    const heard: [string, string, number][] = [];
    const studio = new Studio({ dataDir, config: memoryConfig(), onEvent: (project, e) => { heard.push([project, e.type, e.seq]); throw new Error('the host failed'); } });
    // opening the project finds its run cut short and says so in the log: the host hears that too
    studio.projects();
    assert.deepEqual(heard, [[id, 'paused', 2]]);
    // with no model here, continuing says resumed, then stops with the reason
    await studio.start(id);
    assert.deepEqual(heard.map((h) => h[1]), ['paused', 'resumed', 'error', 'paused']);
    assert.deepEqual(heard.map((h) => h[2]), [2, 3, 4, 5]);
    assert.ok(heard.every((h) => h[0] === id));
    // the run's own log has every one of them, as before
    assert.equal(fs.readFileSync(path.join(dir, '.studio', 'events.jsonl'), 'utf8').trim().split('\n').length, 5);
  } finally { console.error = err; fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a panel hears the files a run names inside the film as paths relative to it (its folder is its day and title, not its id)', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-relpaths-'));
  try {
    const id = '2026-11-05-abc000000001', now = new Date().toISOString();
    // a film made since folders are titled: its folder is not its id, so a full path says nothing a panel can use
    const dir = path.join(dataDir, 'projects', '2026-11-05 弓箭的发展史'), abs = (rel: string) => path.join(dir, rel);
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: '弓箭的发展史', style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'done' }));
    const saved = { withSubs: '/Users/someone/Movies/弓箭的发展史-有字幕.mp4', noSubs: '/Users/someone/Movies/弓箭的发展史-无字幕.mp4' };
    const events = [
      { type: 'page', id: 'p01', status: 'ok', thumb: abs('out/snap/p01-thumb.jpg'), sheet: abs('out/snap/p01-r1.jpg') },
      { type: 'done', video: abs('out/film-with-subtitles.mp4'), videoNoSubs: abs('out/film-no-subtitles.mp4'), duration: 3, saved },
    ].map((e, i) => ({ ...e, seq: i + 1, at: i + 1 }));
    fs.writeFileSync(path.join(dir, '.studio', 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    const heard: LoggedEvent[] = [];
    const off = new Studio({ dataDir, config: memoryConfig() }).subscribe(id, 0, (e) => heard.push(e));
    off();   // the panel went away: a subscription left open keeps watching the log
    assert.deepEqual(heard.map((e) => e.type), ['page', 'done']);
    const page = heard[0] as Extract<LoggedEvent, { type: 'page' }>, done = heard[1] as Extract<LoggedEvent, { type: 'done' }>;
    assert.equal(page.thumb, 'out/snap/p01-thumb.jpg');
    assert.equal(page.sheet, 'out/snap/p01-r1.jpg');
    assert.equal(done.video, 'out/film-with-subtitles.mp4');
    assert.equal(done.videoNoSubs, 'out/film-no-subtitles.mp4');
    // a copy outside the film (the export folder) is not the film's to rename
    assert.deepEqual(done.saved, saved);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a run numbers on from the highest event logged, not the count of lines (a host rebuilt the log with a gap)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-maxseq-'));
  try {
    const id = '2026-10-15-max000000001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'pages' }));
    // events 3 and 4 were never stored, so the log rebuilt from the store skips them
    fs.writeFileSync(path.join(dir, '.studio', 'events.jsonl'), [1, 2, 5].map((seq) => JSON.stringify({ type: 'note', text: 'n', seq, at: seq })).join('\n') + '\n');
    const heard: number[] = [];
    const studio = new Studio({ dataDir, config: memoryConfig(), onEvent: (_p, e) => heard.push(e.seq) });
    studio.projects();   // opening it finds the run cut short and logs that
    assert.deepEqual(heard, [6]);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a run log whose last line was cut short still opens, and numbers on from the highest event', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-cut-'));
  try {
    const id = '2026-10-15-cut000000001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'pages' }));
    // the process died in the middle of writing the last line
    fs.writeFileSync(path.join(dir, '.studio', 'events.jsonl'), [1, 2, 5].map((seq) => JSON.stringify({ type: 'note', text: 'n', seq, at: seq })).join('\n') + '\n{"type":"note","te');
    const heard: number[] = [];
    const studio = new Studio({ dataDir, config: memoryConfig(), onEvent: (_p, e) => heard.push(e.seq) });
    studio.projects();
    assert.deepEqual(heard, [6]);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a host can open a Studio that leaves every project folder as it is, and create a project without starting it', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-nolink-'));
  try {
    const stray = path.join(dataDir, 'projects', '2026-10-15-stray0000001');
    fs.mkdirSync(stray, { recursive: true });
    new Studio({ dataDir, config: memoryConfig({ keys: { anthropic: 'k' }, defaults: { model: 'anthropic/claude-opus-5-5' } as never }), linkProjects: false });
    assert.equal(fs.existsSync(path.join(stray, 'engine')), false);
    const studio = new Studio({ dataDir, config: memoryConfig({ keys: { anthropic: 'k' }, defaults: { model: 'anthropic/claude-opus-5-5' } as never }), linkProjects: false });
    const p = studio.createProject({ topic: 'tides' }, [], { start: false });
    assert.equal(studio.project(p.id).status, 'idle');
    assert.ok(fs.existsSync(path.join(studio.projectDir(p.id), 'index.html')));
    assert.equal(fs.existsSync(path.join(studio.projectDir(p.id), '.studio', 'events.jsonl')), false);
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a run gives its project a history before any agent can touch it', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-githist-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'nowhere/none' } as never }) });
    const p = studio.createProject({ topic: 'tides' }, [], { start: false });
    const dir = studio.projectDir(p.id);
    fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true });
    await studio.start(p.id);   // no model here: the run stops at once, after making the history
    assert.ok(fs.statSync(path.join(dir, '.git')).isDirectory());
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a halted run stops at once and logs nothing; the host that opens the film next finds it cut short', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-halt-'));
  const off: (() => void)[] = [];   // each subscription holds a file watch: let go in the end, even when an assertion fails
  try {
    const id = '2026-10-15-halt00000001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'done' }));
    fs.writeFileSync(path.join(dir, 'script.js'), "const SCRIPT = {\n  META: { style: 'whiteboard', lang: 'zh' },\n  PAGES: [],\n};\n");
    let drawing!: () => void;
    const started = new Promise<void>((r) => { drawing = r; });
    // an export that draws until it is stopped
    const studio = new Studio({ dataDir, config: memoryConfig(), renderer: (_d, o) => new Promise<void>((_ok, fail) => {
      drawing();
      o.signal?.addEventListener('abort', () => fail(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    }) });
    const seen: { type: string }[] = [];
    off.push(studio.subscribe(id, 0, (e) => seen.push(e as never)));
    assert.equal(studio.export(id), true);
    await started;
    const before = seen.length;
    await studio.halt(id);
    assert.deepEqual(seen.slice(before), []);           // no "export canceled", no "paused"
    assert.equal(studio.export(id), false);              // a halted runner starts nothing more
    assert.equal(fs.existsSync(path.join(dir, '.studio', 'run.lock')), false);
    const next = new Studio({ dataDir, config: memoryConfig() });
    const again: { type: string; stage?: string; status?: string }[] = [];
    off.push(next.subscribe(id, 0, (e) => again.push(e as never)));
    assert.ok(again.some((e) => e.type === 'stage' && e.stage === 'render' && e.status === 'failed'), 'the export is found cut short');
  } finally { for (const f of off) f(); fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a film\'s cover is chosen in cover.json: an mp4 made before is out of date, the first page clears it, a link is never read', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-cover-'));
  try {
    const id = '2026-10-17-cover0000001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'done', video: path.join(dir, 'out', 'v-有字幕.mp4'), exported: true }));
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const seen: { type: string; page?: string | null }[] = [];
    const off = studio.subscribe(id, 0, (e) => seen.push(e as never));
    assert.equal(studio.project(id).cover, undefined);
    assert.equal(studio.project(id).stale, false);
    assert.equal(studio.setCover(id, 'p03'), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'cover.json'), 'utf8')), { page: 'p03' });
    assert.equal(studio.project(id).cover, 'p03');
    assert.equal(studio.project(id).stale, true);
    assert.equal(studio.setCover(id, '../x'), false);
    // the first page again: no file, and a host keeping the events itself hears nothing here
    assert.equal(studio.setCover(id, null, { log: false }), true);
    assert.ok(!fs.existsSync(path.join(dir, 'cover.json')));
    assert.deepEqual(seen.filter((e) => e.type === 'cover').map((e) => e.page), ['p03']);
    // a cover.json that links out is not followed
    const outside = path.join(dataDir, 'secret.json');
    fs.writeFileSync(outside, JSON.stringify({ page: 'p09' }));
    fs.symlinkSync(outside, path.join(dir, 'cover.json'));
    assert.equal(studio.project(id).cover, undefined);
    off();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a picture of the user\'s own as the cover: kept by its hash, checked by its bytes, gone when a page is chosen', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-cover-img-'));
  try {
    const id = '2026-10-19-coverimg0001', dir = path.join(dataDir, 'projects', id), now = new Date().toISOString();
    fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.studio', 'project.json'), JSON.stringify({ id, title: id, style: 'whiteboard', durationSec: 60, model: 'nowhere/none', runtime: 'pi', subtitles: true, materials: [], createdAt: now, updatedAt: now }));
    fs.writeFileSync(path.join(dir, '.studio', 'state.json'), JSON.stringify({ stage: 'done', video: path.join(dir, 'out', 'v-有字幕.mp4'), exported: true }));
    const studio = new Studio({ dataDir, config: memoryConfig() });
    const seen: { type: string; page?: string | null; image?: string }[] = [];
    const off = studio.subscribe(id, 0, (e) => seen.push(e as never));
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('one')]);
    const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('two')]);
    assert.equal(studio.setCoverImage(id, Buffer.from('<svg/>')), undefined);
    const a = studio.setCoverImage(id, png)!;
    assert.match(a, /^cover-[0-9a-f]{12}\.png$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'cover.json'), 'utf8')), { image: a });
    assert.equal(studio.project(id).coverImage, a);
    assert.equal(studio.project(id).stale, true);
    // another picture takes the old one's place
    const b = studio.setCoverImage(id, jpg)!;
    assert.match(b, /\.jpg$/);
    assert.ok(!fs.existsSync(path.join(dir, a)) && fs.existsSync(path.join(dir, b)));
    // a page chosen: the picture goes
    assert.equal(studio.setCover(id, 'p02'), true);
    assert.ok(!fs.existsSync(path.join(dir, b)));
    assert.equal(studio.project(id).coverImage, undefined);
    assert.equal(studio.project(id).cover, 'p02');
    assert.deepEqual(seen.filter((e) => e.type === 'cover').map((e) => [e.page, e.image]), [[null, a], [null, b], ['p02', undefined]]);
    // a cover.json naming a picture that is a link out is not taken
    const outside = path.join(dataDir, 'secret.png');
    fs.writeFileSync(outside, png);
    fs.writeFileSync(path.join(dir, 'cover.json'), JSON.stringify({ image: 'cover-000000000000.png' }));
    fs.symlinkSync(outside, path.join(dir, 'cover-000000000000.png'));
    assert.equal(studio.project(id).coverImage, undefined);
    off();
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('a new film takes the user\'s pictures before it starts, and a refused one refuses the film', () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'frametell-assets-'));
  try {
    const studio = new Studio({ dataDir, config: memoryConfig({ defaults: { model: 'anthropic/x' } as Config['defaults'] }), linkProjects: false });
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 10"/>');
    const p = studio.createProject({ topic: 'tides' }, [], { start: false, assets: [{ name: 'Mark.svg', data: svg, note: 'our mark' }] });
    const [a] = studio.assets(p.id);
    assert.deepEqual({ name: a.name, note: a.note, type: a.type, w: a.w, h: a.h }, { name: 'Mark', note: 'our mark', type: 'svg', w: 30, h: 10 });
    assert.equal(studio.updateAsset(p.id, a.file, { note: 'the mark' }).note, 'the mark');
    studio.removeAsset(p.id, a.file);
    assert.deepEqual(studio.assets(p.id), []);
    assert.throws(() => studio.assets('../x'), /not found|不存在/);
    assert.throws(() => studio.addAsset('2026-01-01-nope', { name: 'a.svg', data: svg }), /not found|不存在/);
    const before = studio.projects().length;
    assert.throws(() => studio.createProject({ topic: 'tides' }, [], { start: false, assets: [{ name: 'doc.pdf', data: new TextEncoder().encode('%PDF') }] }));
    assert.equal(studio.projects().length, before, 'no film made half-way');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('the first page goes on by itself when its wait runs out, here; a host that parks its runs goes on for them', async () => {
  const { Projects } = await import('./runner.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-wait-'));
  try {
    for (const here of [true, false]) {
      const store = new Projects(path.join(dir, String(here)), memoryConfig(), undefined, undefined, undefined, undefined, { waitMs: 60, here });
      const p = store.create({ title: 'T', topic: 't', style: 'whiteboard', durationSec: 60, model: 'anthropic/x', lang: 'zh' } as never, []);
      const r = store.runner(p.id) as unknown as { gate?: (f?: string) => void; status: string; emit(e: unknown): void };
      fs.writeFileSync(path.join(store.dir(p.id), '.studio', 'state.json'), JSON.stringify({ stage: 'pages', firstPage: 'waiting', pages: {} }));
      let answered: string | undefined | 'none' = 'none';
      r.gate = (f) => { answered = f; };
      r.status = 'awaiting_approval';
      r.emit({ type: 'first_page', page: 'p01', goOnAt: Date.now() + 60 });
      await new Promise((ok) => setTimeout(ok, 150));
      assert.equal(answered, here ? undefined : 'none', `here: ${here}`);
      // a stop before the time ends the wait
      if (here) {
        answered = 'none'; r.gate = (f) => { answered = f; };
        r.emit({ type: 'first_page', page: 'p01', goOnAt: Date.now() + 60 });
        r.emit({ type: 'paused', reason: 'user' });
        await new Promise((ok) => setTimeout(ok, 150));
        assert.equal(answered, 'none');
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the storyboard never goes on by itself here; a panel that went ahead for a wait run out says so (went_on)', async () => {
  const { Projects } = await import('./runner.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ft-sbwait-'));
  try {
    const store = new Projects(dir, memoryConfig(), undefined, undefined, undefined, undefined, { waitMs: 0, here: true, storyboardMs: 60 });
    const p = store.create({ title: 'T', topic: 't', style: 'whiteboard', durationSec: 60, model: 'anthropic/x', lang: 'zh' } as never, []);
    const r = store.runner(p.id) as unknown as { gate?: (f?: string) => void; status: string; emit(e: unknown): void; approve(f?: string, o?: { waited?: 'storyboard' }): boolean };
    fs.writeFileSync(path.join(store.dir(p.id), '.studio', 'state.json'), JSON.stringify({ stage: 'approval', pages: {} }));
    const log = () => fs.readFileSync(path.join(store.dir(p.id), '.studio', 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).type as string);
    let answered: string | undefined | 'none' = 'none';
    r.gate = (f) => { answered = f; };
    r.status = 'awaiting_approval';
    r.emit({ type: 'approval', storyboard: { pages: [] }, goOnAt: Date.now() + 60 });
    await new Promise((ok) => setTimeout(ok, 150));
    assert.equal(answered, 'none', 'nobody looking: it waits');
    // the person's own go-ahead: no went_on
    r.approve();
    await new Promise((ok) => setTimeout(ok, 10));
    assert.equal(answered, undefined);
    assert.deepEqual(log().slice(-1), ['approval']);
    // the panel's countdown ran out: logged before the film goes on
    answered = 'none'; r.gate = (f) => { answered = f; };
    r.approve(undefined, { waited: 'storyboard' });
    await new Promise((ok) => setTimeout(ok, 10));
    assert.equal(answered, undefined);
    assert.deepEqual(log().slice(-1), ['went_on']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a wait gone on unanswered is still the wait in the log: a run picked up from it does not say the wait again', async () => {
  const { lastStep } = await import('./runner.js');
  assert.equal(lastStep([{ type: 'first_page' }, { type: 'went_on' }])?.type, 'first_page');
  assert.equal(lastStep([{ type: 'approval' }, { type: 'went_on' }, { type: 'note' }])?.type, 'approval');
});
