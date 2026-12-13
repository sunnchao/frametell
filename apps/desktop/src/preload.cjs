// The panel's StudioClient over IPC. Same method names as the HTTP client; files are read in the page and sent as bytes.
const { contextBridge, ipcRenderer } = require('electron');

// Electron wraps a main-process error as "Error invoking remote method 'studio:call': Error: …"; the panel shows the message
const call = (method, ...args) => ipcRenderer.invoke('studio:call', method, args)
  .catch((e) => { throw new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '')); });
const withBase = (p) => ({ ...p, previewBase: `studio://app/p/${p.id}/` });
const handlers = new Map();
ipcRenderer.on('studio:event', (_e, subId, ev) => handlers.get(subId)?.(ev));

contextBridge.exposeInMainWorld('studioBridge', {
  settings: () => call('settings'),
  updateSettings: (patch) => call('updateSettings', patch),
  providers: () => call('providers'),
  env: () => call('env'),
  styles: () => call('styles'),
  models: () => call('models'),
  // a few topics for the new-video box, from the user's own model
  ideas: (input) => call('ideas', input),
  voices: () => call('voices'),
  addVoice: (input) => call('addVoice', input),
  projects: async () => (await call('projects')).map(withBase),
  project: async (id) => withBase(await call('project', id)),
  /** the folder this film is kept in (its day and title) */
  projectDir: (id) => call('projectDir', id),
  /** rename the folders of films made before readable names; a film being made is skipped */
  tidyFolders: () => call('tidyFolders'),
  createProject: async (input, files, assets) => {
    const list = await Promise.all(files.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
    // the user's pictures (素材) given with the film: their bytes, their small copy and their note, as the HTTP client sends them
    const pics = await Promise.all((assets ?? []).map(async (a) => ({
      name: a.file.name, data: new Uint8Array(await a.file.arrayBuffer()),
      ...(a.thumb ? { thumb: new Uint8Array(await a.thumb.arrayBuffer()) } : {}), ...(a.note ? { note: a.note } : {}),
    })));
    return withBase(await call('createProject', input, list, pics.length ? { assets: pics } : {}));
  },
  start: (id) => call('start', id),
  approve: (id, feedback) => call('approve', id, feedback),
  redrawPicture: (id, picture, note) => call('redrawPicture', id, picture, note),
  stop: (id) => call('stop', id),
  deleteProject: (id) => call('deleteProject', id),
  moveProject: (id, group) => call('moveProject', id, group),
  say: (id, text, refs) => call('say', id, text, refs),
  attach: async (id, file) => call('attach', id, file.name, new Uint8Array(await file.arrayBuffer())),
  // the film's own pictures (素材): the list, and one kept, renamed or removed
  assets: (id) => call('assets', id),
  addAsset: async (id, file, o = {}) => call('addAsset', id, {
    name: o.name || file.name, data: new Uint8Array(await file.arrayBuffer()),
    ...(o.thumb ? { thumb: new Uint8Array(await o.thumb.arrayBuffer()) } : {}), ...(o.note ? { note: o.note } : {}),
  }),
  updateAsset: (id, file, patch) => call('updateAsset', id, file, patch),
  removeAsset: (id, file) => call('removeAsset', id, file),
  timeline: (id) => call('timeline', id),
  frames: (id, times) => call('frames', id, times),
  export: (id) => call('export', id),
  setCover: (id, page) => call('setCover', id, page),
  setCoverImage: async (id, file) => { const image = await call('setCoverImage', id, new Uint8Array(await file.arrayBuffer())); if (!image) throw new Error('refused'); return image; },
  // the film edited by hand: a draft beside it, saved as a version of its history
  edit: {
    info: async (id) => ({ ...(await call('editInfo', id)), previewUrl: `studio://app/e/${id}/` }),
    page: (id, page) => call('editPage', id, page),
    put: (id, page, b) => call('putEditPage', id, page, b.base, b.source, b.did),
    save: (id, label) => call('saveEdit', id, label),
    drop: (id) => call('dropEdit', id),
    versions: (id) => call('versions', id),
    restore: (id, n) => call('restoreVersion', id, n),
  },
  subscribe: (id, since, onEvent, onState) => {
    const subId = Math.random().toString(36).slice(2);
    let last = since;
    handlers.set(subId, (ev) => { if (ev.seq > last) { last = ev.seq; onEvent(ev); } });
    ipcRenderer.invoke('studio:subscribe', subId, id, since).then(() => onState && onState('open'));
    return () => { handlers.delete(subId); ipcRenderer.invoke('studio:unsubscribe', subId); };
  },
  voicePreviewUrl: (v) => v.previewUrl || `studio://app/voice/${v.provider}/${encodeURIComponent(v.id)}`,
  fileUrl: (p, rel) => `studio://app/p/${p.id}/` + rel.split('/').map(encodeURIComponent).join('/'),
  platform: process.platform,
  reveal: (file) => ipcRenderer.invoke('studio:reveal', file),
  // the film's folder in Finder / Explorer
  revealProject: async (id) => ipcRenderer.invoke('studio:reveal', await call('projectDir', id)),
  // a folder opened in Finder / Explorer (the working folder, or one inside it)
  openFolder: (dir) => ipcRenderer.invoke('studio:openFolder', dir),
  pickFolder: (current) => ipcRenderer.invoke('studio:pickFolder', current),
});
