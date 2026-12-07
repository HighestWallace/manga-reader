import { buildLibrary, escapeHTML as esc, groupSeries, isImage, naturalSort, normalizeSmb, progressFor, spreadIndices } from './core.js';
import { restoreAuthorizedSources } from './permissions.js';
import { createSyncClient, normalizeSyncName, progressFingerprint, syncKey } from './sync-client.js';

const $ = id => document.getElementById(id);
const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
const STORAGE = 'manxia.state.v1';
const defaults = { sources: [], history: {}, smb: [], lastSmb: '', settings: { mode: 'spread', direction: 'rtl', coverAlone: true, width: 85, theme: 'auto' } };
let storageAvailable = true;
let hasSavedState = false;
function loadState() {
  try {
    const s = JSON.parse(localStorage.getItem(STORAGE) || 'null');
    if (!s) return structuredClone(defaults);
    hasSavedState = true;
    return { ...structuredClone(defaults), ...s, sources: Array.isArray(s.sources) ? s.sources : [], smb: Array.isArray(s.smb) ? s.smb : [], history: s.history || {}, settings: { ...defaults.settings, ...s.settings } };
  } catch { storageAvailable = false; return structuredClone(defaults); }
}
const state = loadState();
const libraries = new Map();
const handles = new Map();
const rawSources = new Map();
const sourceStatus = new Map();
const urls = new Map();
let dbPromise;
let busy = false;
let pendingSmb = '';
let activeView = 'library';
let activeSeriesId = null;
let seriesReversed = false;
let reader = null;
let renderToken = 0;
let scrollObserver;
let scrollFrame = 0;
let toastTimer;
let historyTimer;
let thumbnailObserver;
let coverToken = 0;
let waitingForPicker = false;
let pickerCheckTimer;
let pickerStallTimer;
let syncSourceId = null;
const nextFrame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
function clearPickerWatch() {
  waitingForPicker = false;
  clearTimeout(pickerCheckTimer);
  clearTimeout(pickerStallTimer);
}
const deferredCloud = new Map();
const cloudSync = createSyncClient({state,save,onRemote:receiveCloudProgress,onStatus:renderSyncStatus,onLibraries:()=>{renderSyncLibraries();}});

function save() {
  try { localStorage.setItem(STORAGE, JSON.stringify(state)); }
  catch { storageAvailable = false; toast('浏览器未能保存记录。请检查网站存储权限或剩余空间。'); }
}
function toast(message, duration = 4500) {
  clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, duration);
}
function openDB() {
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open('manxia-local-library', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('roots');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}
async function dbGetAll() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const req = db.transaction('roots').objectStore('roots').getAll();
    req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error);
  });
}
async function dbPut(id, handle) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('roots', 'readwrite'); tx.objectStore('roots').put({ id, handle }, id);
    tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
  });
}
async function dbDelete(id) {
  try {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('roots', 'readwrite'); tx.objectStore('roots').delete(id);
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
    });
  } catch { /* Metadata remains usable even when directory handles cannot be stored. */ }
}
function books() { return [...libraries.values()].flat(); }
function findBook(id) { return books().find(b => b.id === id); }
function seriesList() { return groupSeries(books()); }
function findSeries(id) { return seriesList().find(s => s.id === id); }
function adjacentSeriesBook(bookId, delta) {
  const s = seriesList().find(item => item.books.some(b => b.id === bookId));
  if (!s || s.books.length < 2) return null;
  const idx = s.books.findIndex(b => b.id === bookId);
  return s.books[idx + delta] || null;
}
function seriesProgress(series) {
  let latestBook = null;
  let latestHistory = null;
  for (const b of series.books) {
    const h = state.history[b.id];
    if (h && (!latestHistory || h.time > latestHistory.time)) {
      latestHistory = h;
      latestBook = b;
    }
  }
  if (!latestHistory || !latestBook) return { latestBook: null, latestHistory: null, percent: 0, time: 0 };
  if (series.books.length === 1) {
    return { latestBook, latestHistory, percent: Math.min(100, Math.round(latestHistory.percent || 0)), time: latestHistory.time || 0 };
  }
  let beforePages = 0;
  for (const b of series.books) {
    if (b.id === latestBook.id) break;
    beforePages += b.pageCount;
  }
  const inBookPages = Math.round(((latestHistory.percent || 0) / 100) * latestBook.pageCount);
  const rawPct = series.pageCount ? Math.round(((beforePages + inBookPages) / series.pageCount) * 100) : 0;
  const percent = Math.min(100, (latestHistory.page > 0 || beforePages > 0) ? Math.max(1, rawPct) : rawPct);
  return { latestBook, latestHistory, percent, time: latestHistory.time || 0 };
}
function sourceFor(id) { return state.sources.find(s => s.id === id); }
function dateLabel(time) { return new Date(time).toLocaleString('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }); }
function displayAddress(address) { try { return decodeURI(address); } catch { return address; } }
function resolvedTheme() {
  const pref = state.settings.theme || 'auto';
  if (pref === 'dark' || pref === 'light') return pref;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function applyTheme() {
  const theme = resolvedTheme();
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#111312' : '#f4f2ec');
  if ($('themeToggle')) {
    $('themeToggle').setAttribute('aria-label', theme === 'dark' ? '切换浅色主题' : '切换深色主题');
    $('themeToggle').title = theme === 'dark' ? '切换浅色主题' : '切换深色主题';
  }
}
function renderSyncStatus(phase) {
  const bound=state.sources.some(s=>s.syncLibraryId);
  const labels={connecting:'同步中',synced:bound?'已同步':'已连接',pending:'待同步',offline:'离线',login:'需登录'};
  $('syncStatus').textContent=labels[phase]||'同步';
  if($('syncButton'))$('syncButton').dataset.phase=phase||'connecting';
  $('syncMessage').textContent=phase==='offline'?'当前离线，阅读记录先保存在本机，恢复连接后重试。':phase==='login'?'请登录同一个 ChatGPT 账号以同步。':bound?'同一个账号、同一个书库，共用章节与页码记录。':'同步服务已连接。给漫画命名并绑定同步后，多设备同名即可共享进度。';
  $('syncSignIn').hidden=phase!=='login';
}
function renderSyncLibraries() {
  if(!$('syncTarget'))return;
  const previous=$('syncTarget').value;
  $('syncTarget').innerHTML='<option value="">按同步名称自动匹配 / 新建</option>'+cloudSync.libraries.map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
  if([...$('syncTarget').options].some(o=>o.value===previous))$('syncTarget').value=previous;
}
function receiveCloudProgress(remote) {
  for(const source of state.sources.filter(s=>s.syncLibraryId===remote.libraryId)){
    const id=`${source.id}::${remote.bookKey}`, pending=state.sync?.pending?.[syncKey(remote.libraryId,remote.bookKey)];
    if(pending && !pending.seed && pending.eventId!==remote.eventId && pending.readAt>=remote.readAt)continue;
    if(reader?.book.id===id){deferredCloud.set(id,remote);continue;}
    state.history[id]={...remote.record,sourceId:source.id,bookKey:remote.bookKey,title:findBook(id)?.title||remote.record.title,time:remote.readAt};
  }
  save();if(!reader){renderLibrary();renderHistory();}
}
function restoreCloudHistory(source) {
  if(!source.syncLibraryId)return;
  const entries=Object.values(state.history).filter(h=>h.sourceId===source.id);
  const keys=new Set([...(libraries.get(source.id)||[]).map(b=>b.key),...entries.map(h=>h.bookKey)]);
  for(const key of keys){const remote=cloudSync.remote(source.syncLibraryId,key);if(remote)receiveCloudProgress(remote);}
}
async function applySyncBinding(source,library,syncName) {
  source.syncLibraryId=library.id;source.syncName=library.name||syncName;source.syncOptOut=false;source.grouping=library.grouping;
  if(rawSources.has(source.id))libraries.set(source.id,buildLibrary(rawSources.get(source.id),source.name,source.id,source.grouping));
  restoreCloudHistory(source);
  for(const history of Object.values(state.history).filter(h=>h.sourceId===source.id)){
    if(!cloudSync.remote(library.id,history.bookKey))cloudSync.mark(library.id,history.bookKey,history,true);
  }
  save();renderLibrary();renderHistory();renderSyncStatus(cloudSync.phase);
}
function showSyncDialog(sourceId=null) {
  const sources=state.sources.filter(s=>!s.demo);
  syncSourceId=sourceId||sources[0]?.id||null;
  $('syncSource').innerHTML=sources.map(s=>`<option value="${esc(s.id)}">${esc(s.name)}</option>`).join('');
  if(syncSourceId)$('syncSource').value=syncSourceId;
  renderSyncLibraries();updateSyncSourceForm();$('syncDialog').showModal();cloudSync.sync();
}
function updateSyncSourceForm() {
  const source=sourceFor(syncSourceId);
  const boundLib=cloudSync.libraries.find(l=>l.id===source?.syncLibraryId);
  const currentName=source?.syncName||boundLib?.name||source?.name||'';
  $('syncName').value=currentName;$('syncError').textContent='';
  $('bindSync').disabled=!source;$('unbindSync').hidden=!source?.syncLibraryId;
  $('syncTarget').value=source?.syncLibraryId||'';
  $('syncBoundInfo').textContent=source?.syncLibraryId?`此设备已绑定同步名称「${source.syncName||boundLib?.name||source.name}」。其他设备命名同名即可接续阅读。`:source?'给这本漫画或目录起一个同步名称；其他设备绑定时输入相同名称即可自动匹配进度。':'请先添加漫画文件夹，再绑定同步。';
}
function revokeSource(id) {
  for (const [key, url] of urls) if (key.startsWith(`${id}:`)) { URL.revokeObjectURL(url); urls.delete(key); }
}
async function pageURL(page, sourceId) {
  const key = `${sourceId}:${page.path}`;
  if (urls.has(key)) return urls.get(key);
  const file = await page.getFile();
  const url = URL.createObjectURL(file);
  urls.set(key, url);
  if (urls.size > 100) {
    const visible = new Set([...document.images].map(img => img.src));
    for (const [oldKey, oldURL] of urls) {
      if (urls.size <= 60) break;
      if (!visible.has(oldURL) && oldKey !== key) { URL.revokeObjectURL(oldURL); urls.delete(oldKey); }
    }
  }
  return url;
}

async function scanHandle(handle) {
  const entries = []; let skipped = 0; let directories = 0;
  async function walk(dir, prefix = '', depth = 0) {
    if (depth > 60) { skipped++; return; }
    for await (const [name, child] of dir.entries()) {
      if (name.startsWith('.')) continue;
      const path = prefix + name;
      if (child.kind === 'directory') {
        directories++;
        if (directories % 50 === 0) toast(`正在整理 ${handle.name}…已找到 ${entries.length} 张图片`, 10000);
        try { await walk(child, path + '/', depth + 1); } catch { skipped++; }
      } else if (isImage(path)) entries.push({ path, getFile: () => child.getFile() });
    }
  }
  await walk(handle);
  return { entries, skipped };
}

async function registerSource(entries, name, handle = null, existingId = null, smb = '') {
  if (!entries.length) { toast('这个目录里没有支持的漫画图片。支持 JPG、PNG、WEBP、GIF、AVIF、BMP。'); return false; }
  let existing = existingId ? sourceFor(existingId) : null;
  if (!existing && handle) {
    for (const [id, old] of handles) {
      try { if (await old.isSameEntry(handle)) { existing = sourceFor(id); break; } } catch { /* Reauthorization will handle unavailable roots. */ }
    }
  }
  // Safari has no persistent handles. Re-selecting the same named root restores its records.
  if (!existing) existing = state.sources.find(s => s.name === name && (s.smb || '') === smb);
  const source = existing || { id: crypto.randomUUID(), name, addedAt: Date.now(), grouping:'auto' };
  if (existing) revokeSource(source.id);
  source.kind = handle ? 'handle' : 'files';
  source.smb = smb || source.smb || '';
  source.pageCount = entries.length;
  source.lastOpened = Date.now();
  sourceStatus.set(source.id, 'ready');
  if (!existing) state.sources.push(source);
  rawSources.set(source.id, entries);
  const grouped = buildLibrary(entries, name, source.id, source.grouping);
  for(const [id,history] of Object.entries(state.history))if(history.sourceId===source.id && history.bookKey){
    const bookKey=history.bookKey.normalize('NFC'),canonical=`${source.id}::${bookKey}`;
    if(canonical!==id){if(!state.history[canonical]||history.time>state.history[canonical].time)state.history[canonical]={...history,bookKey};delete state.history[id];}
  }
  source.bookCount = grouped.length;
  libraries.set(source.id, grouped);
  if (handle) {
    handles.set(source.id, handle);
    try { await dbPut(source.id, handle); } catch { toast('已打开目录；此浏览器无法记住目录授权，下次请重新选择。'); }
  }
  if (source.smb) { recordSmb(source.smb, true); }
  save(); renderLibrary(); renderHistory();
  restoreCloudHistory(source);
  return true;
}

async function chooseDirectory({ fallback = false, sourceId = null, smb = '' } = {}) {
  if (busy) return toast('正在整理目录，请稍候。');
  pendingSmb = smb;
  if (fallback || !('showDirectoryPicker' in window)) {
    const input = $('folderInput');
    input.dataset.sourceId = sourceId || '';
    input.value = '';
    clearPickerWatch();
    waitingForPicker = true;
    input.click();
    return;
  }
  try {
    const handle = await window.showDirectoryPicker({ id:'manxia-manga-library', mode:'read' });
    busy = true; toast('正在整理漫画目录…', 20000);
    const { entries, skipped } = await scanHandle(handle);
    if (await registerSource(entries, handle.name, handle, sourceId, smb)) toast(`已打开 ${handle.name} · ${entries.length} 张图片${skipped ? `，${skipped} 个目录无法读取` : ''}`);
  } catch (error) {
    if (error.name !== 'AbortError') toast('目录暂时无法读取，请确认 SMB 已连接，或使用“兼容目录选择”。', 7000);
  } finally { busy = false; pendingSmb = ''; renderSourceRows(); }
}

function watchPickerReturn() {
  if (!waitingForPicker) return;
  clearTimeout(pickerCheckTimer);
  clearTimeout(pickerStallTimer);
  pickerCheckTimer = setTimeout(() => {
    if (!waitingForPicker) return;
    toast('若已选择目录，系统正在读取文件（SMB 大目录可能需要等待数十秒）…', 15000);
    pickerStallTimer = setTimeout(() => {
      if (!waitingForPicker) return;
      clearPickerWatch();
      toast('iPad 长时间未收到目录文件。SMB 包含数千张图时系统可能中断，建议改用 Safari 或逐本选择单个漫画文件夹。', 12000);
    }, 15000);
  }, 600);
}
window.addEventListener('focus', watchPickerReturn);
document.addEventListener('visibilitychange', () => { if (!document.hidden) watchPickerReturn(); });
$('folderInput').addEventListener('cancel', () => { clearPickerWatch(); pendingSmb = ''; });

$('folderInput').addEventListener('change', async event => {
  clearPickerWatch();
  const fileList = event.target.files;
  if (!fileList || !fileList.length) {
    pendingSmb = '';
    toast('未收到目录文件。iPad 选择大型 SMB 目录时可能被系统中断，建议逐本选择单个漫画文件夹或改用 Safari。', 9000);
    return;
  }
  busy = true;
  toast(`已收到 ${fileList.length} 个文件，正在整理书架…`, 30000);
  await nextFrame();
  try {
    const files = Array.from(fileList);
    const firstRel = files[0].webkitRelativePath || '';
    const root = firstRel.split('/')[0] || '本地漫画';
    const entries = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      if (!isImage(file.name)) continue;
      const rel = file.webkitRelativePath;
      const slash = rel ? rel.indexOf('/') : -1;
      entries.push({ path: slash !== -1 ? rel.slice(slash + 1) : file.name, getFile: async () => file });
    }
    await nextFrame();
    if (await registerSource(entries, root, null, event.target.dataset.sourceId || null, pendingSmb)) {
      toast(`已在本机打开 ${entries.length} 张图片，封面将按需加载。`);
    }
  } catch (error) {
    console.warn('目录读取失败', error);
    toast('目录读取失败，请重试或改为逐本选择单个漫画文件夹。', 7000);
  }
  finally { busy = false; pendingSmb = ''; event.target.value = ''; renderSourceRows(); }
});
$('imageInput').addEventListener('change', async event => {
  const files = [...event.target.files].filter(f => isImage(f.name));
  if (!files.length) return;
  const name = files[0].name.replace(/\.[^.]+$/, '') + ' · 图片选集';
  const entries = files.map(file => ({ path: file.name, getFile: async () => file }));
  if (await registerSource(entries, name)) toast(`已打开 ${files.length} 张图片；本入口按单话阅读。`);
  event.target.value = '';
});

async function reconnect(id) {
  const handle = handles.get(id);
  if (!handle) return chooseDirectory({ fallback: !('showDirectoryPicker' in window), sourceId:id, smb:sourceFor(id)?.smb || '' });
  if (busy) return;
  try {
    if (await handle.requestPermission({mode:'read'}) !== 'granted') { sourceStatus.set(id,'denied');renderSourceRows();toast('请允许目录读取，或重新选择同一个漫画文件夹。'); return; }
    busy = true; toast('正在重新打开书库…', 20000);
    sourceStatus.set(id,'loading');renderSourceRows();
    const {entries, skipped} = await scanHandle(handle);
    if (await registerSource(entries, handle.name, handle, id, sourceFor(id)?.smb || '')) toast(`书库已连接${skipped ? `，${skipped} 个目录不可读` : ''}，可以接着上次阅读。`);
  } catch(error) { console.warn('书库重连失败',error.name,error.message);sourceStatus.set(id,'unavailable');toast('书库不可用。请确认共享盘已挂载，或用“添加文件夹”重新选择目录。', 7000); }
  finally { if(!libraries.has(id) && sourceStatus.get(id)==='loading')sourceStatus.set(id,'unavailable');busy = false;renderSourceRows(); }
}
function sourceConnectionLabel(source) {
  if (libraries.has(source.id)) return '已连接';
  const labels = { checking:'检查目录权限…', loading:'正在自动恢复…', prompt:'需要点击确认访问', denied:'读取权限未允许', unavailable:'目录不可用，请检查挂载', reselect:'此浏览器需要重新选择目录' };
  return labels[sourceStatus.get(source.id)] || '等待自动恢复';
}
function sourceStateKey(source) {
  if (libraries.has(source.id)) return 'ready';
  return sourceStatus.get(source.id) || 'checking';
}
function renderSourceRows() {
  $('sourceList').innerHTML = state.sources.map(s => {
    const statusKey = sourceStateKey(s);
    const syncLabel = s.syncLibraryId ? ` · 已同步：${s.syncName || '已绑定'}` : '';
    const meta = s.demo
      ? '示例书库 · 不含真实漫画'
      : `${s.smb?'SMB 目录':'本地目录'} · ${s.pageCount || 0} 张图片${syncLabel}`;
    return `<div class="source-row" data-status="${esc(statusKey)}"><div class="source-icon">${icon(s.smb?'server':'folder')}</div><div class="source-label"><div class="source-title-line"><strong>${esc(s.name)}</strong><span class="source-badge">${esc(sourceConnectionLabel(s))}</span></div><small>${esc(meta)}</small></div><div class="source-controls">${s.demo?'':`<select data-group="${esc(s.id)}" aria-label="${esc(s.name)} 的目录识别" ${busy||s.syncLibraryId?'disabled':''} title="同步书库在各设备使用同一识别方式；需调整时先解除本机绑定"><option value="auto" ${s.grouping==='auto'?'selected':''}>自动识别</option><option value="single" ${s.grouping==='single'?'selected':''}>作为单本</option><option value="multiple" ${s.grouping==='multiple'?'selected':''}>作为多本</option></select><button class="button outline" data-reconnect="${esc(s.id)}" ${busy?'disabled':''}>${sourceStatus.get(s.id)==='loading'?'恢复中…':libraries.has(s.id)?'刷新目录':handles.has(s.id)?'确认访问':'重新选择'}</button><button class="button outline" data-sync-source="${esc(s.id)}">${s.syncLibraryId?'同步设置':'绑定同步'}</button>`}<button class="icon-button" data-remove="${esc(s.id)}" ${busy?'disabled':''} aria-label="从书架移除 ${esc(s.name)}">${icon('close')}</button></div></div>`;
  }).join('');
}

function renderLibrary() {
  renderSourceRows();
  const allSeries = seriesList();
  const query = $('search').value.trim().toLocaleLowerCase();
  const filtered = allSeries.filter(s =>
    s.title.toLocaleLowerCase().includes(query) ||
    s.books.some(b => b.title.toLocaleLowerCase().includes(query))
  );
  const progressMap = new Map(filtered.map(s => [s.id, seriesProgress(s)]));
  filtered.sort((a, b) => $('sort').value === 'name'
    ? naturalSort(a.title, b.title)
    : (progressMap.get(b.id).time - progressMap.get(a.id).time) || naturalSort(a.title, b.title)
  );
  const totalItems = allSeries.reduce((n, s) => n + s.items.length, 0);
  $('bookCount').textContent = String(allSeries.length).padStart(2, '0');
  $('navBookCount').textContent = allSeries.length;
  $('shelfDescription').textContent = allSeries.length
    ? `共 ${allSeries.length} 部漫画 · ${totalItems} 个分册/章节`
    : state.sources.length
      ? '打开网页时自动恢复已授权的目录；需要确认的目录会显示在下方。'
      : '选择漫画总目录或单本漫画文件夹';
  $('emptyState').hidden = allSeries.length > 0 || !!query;
  $('bookGrid').innerHTML = filtered.map(series => {
    const info = progressMap.get(series.id);
    const h = info.latestHistory;
    const pct = info.percent;
    const isDemo = series.books.every(b => sourceFor(b.sourceId)?.demo);
    const unit = series.books.length > 1 && !series.hasSections ? '册' : '话';
    const tagText = isDemo ? '示例' : `${series.items.length} ${unit}`;
    const currentItem = h ? series.items.find(it => it.bookId === info.latestBook.id && it.chapterIndex === (h.chapterIndex ?? 0)) : null;
    const subtitle = h
      ? `${currentItem?.sectionTitle ? `${currentItem.sectionTitle} · ` : ''}${currentItem?.title || h.chapterTitle} · 第 ${h.page + 1} 页`
      : `${series.items.length} ${unit} · ${series.pageCount} 页`;
    return `<button class="book-card" data-series="${esc(series.id)}" aria-label="查看 ${esc(series.title)} 分册目录"><div class="book-cover"><img data-cover="${esc(series.coverBook.id)}" alt="${esc(series.title)} 封面" loading="lazy"><span class="book-tag">${esc(tagText)}</span>${h ? `<span class="book-percent-pill">${pct}%</span><div class="book-progress"><span></span></div>` : ''}</div><h3>${esc(series.title)}</h3><p>${esc(subtitle)}</p></button>`;
  }).join('') || (query ? '<p class="no-results">没有找到这本漫画，换个名字试试。</p>' : '');
  // CSP disallows inline styles: progress values are assigned as DOM properties.
  for (const bar of $('bookGrid').querySelectorAll('.book-progress>span')) {
    const sid = bar.closest('[data-series]')?.dataset.series;
    bar.style.width = `${Math.min(100, progressMap.get(sid)?.percent || 0)}%`;
  }
  const latest = Object.entries(state.history).filter(([id]) => findBook(id)).sort((a,b)=>b[1].time-a[1].time)[0];
  $('continueSection').hidden = !latest || !!query;
  if (latest) {
    const [latestId, latestH] = latest;
    const pct = Math.min(100, Math.round(latestH.percent || 0));
    $('continueSection').innerHTML = `<div class="continue-card"><div class="continue-thumb"><img data-cover="${esc(latestId)}" alt="${esc(latestH.title)} 封面" loading="lazy"></div><div class="continue-meta"><span class="continue-eyebrow">继续阅读</span><h3>${esc(latestH.title)}</h3><p>${esc(latestH.chapterTitle)} · 第 ${latestH.page+1} 页</p><div class="continue-progress"><div class="continue-bar"><span></span></div><small>${pct}%</small></div></div><button class="button primary" data-book="${esc(latestId)}"><span>继续阅读</span>${icon('arrow')}</button></div>`;
    const continueBar = $('continueSection').querySelector('.continue-bar>span');
    if (continueBar) continueBar.style.width = `${pct}%`;
  } else {
    $('continueSection').innerHTML = '';
  }
  if (activeView === 'series') renderSeries();
  else setupCovers();
}
function openSeries(seriesId) {
  activeSeriesId = seriesId;
  seriesReversed = false;
  switchView('series');
}
function renderSeries() {
  const series = findSeries(activeSeriesId);
  if (!series) {
    activeSeriesId = null;
    if (activeView === 'series') switchView('library');
    return;
  }
  const info = seriesProgress(series);
  const h = info.latestHistory;
  const resumeBook = info.latestBook || series.books[0];
  const unit = series.books.length > 1 && !series.hasSections ? '册' : '话';
  const primarySource = sourceFor(series.coverBook.sourceId);
  $('seriesCrumb').textContent = `书架 / ${series.title}`;
  $('volumeCount').textContent = String(series.items.length).padStart(2, '0');
  $('seriesOrderBtn').textContent = seriesReversed ? '倒序排列' : '正序排列';

  const currentResumeItem = h
    ? series.items.find(it => it.bookId === info.latestBook.id && it.chapterIndex === (h.chapterIndex ?? 0))
    : null;
  const progressText = h
    ? `上次读到：${currentResumeItem?.sectionTitle ? `${currentResumeItem.sectionTitle} · ` : ''}${currentResumeItem?.title || h.chapterTitle} · 第 ${h.page + 1} 页`
    : '尚未开始阅读';

  $('seriesHero').innerHTML = `<div class="series-hero-cover"><img data-cover="${esc(series.coverBook.id)}" alt="${esc(series.title)} 封面"></div><div class="series-hero-info"><span class="eyebrow">MANGA SERIES</span><h1>${esc(series.title)}</h1><div class="series-stats"><span class="series-stat-pill">共 ${series.items.length} ${unit}</span><span class="series-stat-pill">${series.pageCount} 页</span>${series.books.length > 1 ? `<span class="series-stat-pill">已合并 ${series.books.length} 个分册目录</span>` : ''}</div><div class="series-hero-progress"><p>${esc(progressText)}</p><div class="continue-progress"><div class="continue-bar"><span></span></div><small>${info.percent}%</small></div></div><div class="series-hero-actions"><button class="button primary" data-book="${esc(resumeBook.id)}"><span>${h ? '继续阅读' : '开始阅读'}</span>${icon('arrow')}</button>${primarySource && !primarySource.demo ? `<button class="button outline" data-sync-source="${esc(primarySource.id)}">${primarySource.syncLibraryId ? `同步设置（${esc(primarySource.syncName || '已绑定')}）` : '绑定同步'}</button>` : ''}</div></div>`;
  const heroBar = $('seriesHero').querySelector('.continue-bar>span');
  if (heroBar) heroBar.style.width = `${info.percent}%`;

  const orderedItems = seriesReversed ? [...series.items].reverse() : series.items;
  const renderCard = item => {
    const bh = state.history[item.bookId];
    const isCurrent = !!(bh && bh.chapterPath?.normalize('NFC') === findBook(item.bookId)?.chapters[item.chapterIndex]?.path.normalize('NFC'));
    return `<button class="volume-card${isCurrent ? ' is-current' : ''}" data-open-book="${esc(item.bookId)}" data-open-chapter="${item.chapterIndex}" aria-label="阅读 ${esc(item.title)}"><div class="volume-cover"><img data-cover-book="${esc(item.bookId)}" data-cover-chapter="${item.chapterIndex}" alt="${esc(item.title)} 封面" loading="lazy"><span class="volume-badge">${item.pageCount} 页</span>${isCurrent ? `<span class="volume-current-badge">读至第 ${bh.page + 1} 页</span>` : ''}</div><h3>${esc(item.title)}</h3><p>${isCurrent ? `上次阅读 · ${dateLabel(bh.time)}` : `${item.pageCount} 页`}</p></button>`;
  };

  if (series.hasSections) {
    const sections = [];
    const bySection = new Map();
    for (const item of orderedItems) {
      const sec = item.sectionTitle || series.title;
      if (!bySection.has(sec)) {
        const list = [];
        bySection.set(sec, list);
        sections.push([sec, list]);
      }
      bySection.get(sec).push(item);
    }
    $('volumeList').innerHTML = sections.map(([sec, items]) =>
      `<div class="volume-group"><h3 class="volume-group-heading">${esc(sec)}（${items.length} 话）</h3><div class="volume-grid">${items.map(renderCard).join('')}</div></div>`
    ).join('');
  } else {
    $('volumeList').innerHTML = `<div class="volume-grid">${orderedItems.map(renderCard).join('')}</div>`;
  }
  setupCovers();
}
function setupCovers() {
  thumbnailObserver?.disconnect();
  const token = ++coverToken;
  const queue = [];
  let active = 0;
  const MAX_CONCURRENT = 2;

  const pump = () => {
    while (active < MAX_CONCURRENT && queue.length && token === coverToken) {
      const img = queue.shift();
      if (!img.isConnected) continue;
      const bookId = img.dataset.coverBook || img.dataset.cover;
      const chapterIdx = img.dataset.coverChapter !== undefined ? Number(img.dataset.coverChapter) : 0;
      const b = findBook(bookId);
      const page = b?.chapters[chapterIdx]?.pages[0] || b?.chapters[0]?.pages[0];
      if (!b || !page) continue;
      active++;
      pageURL(page, b.sourceId)
        .then(url => {
          if (token !== coverToken || !img.isConnected) return;
          img.decoding = 'async';
          img.src = url;
          return Promise.race([
            img.decode().catch(() => {}),
            new Promise(resolve => setTimeout(resolve, 4000)),
          ]);
        })
        .catch(() => {
          if (img.isConnected) img.alt = '封面暂不可用，请重新连接目录';
        })
        .finally(() => {
          active--;
          pump();
        });
    }
  };

  thumbnailObserver = new IntersectionObserver(items => {
    for (const item of items) if (item.isIntersecting) {
      const img = item.target;
      thumbnailObserver.unobserve(img);
      queue.push(img);
    }
    pump();
  }, { rootMargin: '80px' });
  document.querySelectorAll('img[data-cover],img[data-cover-book]').forEach(img => thumbnailObserver.observe(img));
}
function renderHistory() {
  const list = Object.entries(state.history).sort((a,b)=>b[1].time-a[1].time);
  $('historyList').innerHTML = list.length ? list.map(([id,h]) => {
    const connected = !!findBook(id);
    const pct = Math.min(100, Math.round(h.percent || 0));
    const thumb = connected
      ? `<div class="history-thumb"><img data-cover="${esc(id)}" alt="${esc(h.title)} 封面" loading="lazy"></div>`
      : `<div class="history-thumb" aria-hidden="true">${icon('book')}</div>`;
    return `<article class="history-row" data-history-id="${esc(id)}">${thumb}<div class="history-info"><h3>${esc(h.title)}</h3><p>${esc(h.chapterTitle)} · 第 ${h.page+1} 页</p><div class="history-sub"><div class="history-bar"><span></span></div><small>已读 ${pct}% · ${dateLabel(h.time)}${connected?'':' · 目录尚未连接'}</small></div></div><div class="history-actions"><button class="button outline small" data-resume="${esc(id)}">${connected?'继续阅读':'连接目录'}</button><button class="icon-button" data-forget="${esc(id)}" aria-label="移除 ${esc(h.title)} 的阅读记录">${icon('trash')}</button></div></article>`;
  }).join('') : '<div class="empty-state"><div class="empty-icon">'+icon('history')+'</div><h3>还没有阅读足迹</h3><p>翻开一本漫画，漫匣会为你记住这一页。</p></div>';
  for (const bar of $('historyList').querySelectorAll('.history-bar>span')) {
    const id = bar.closest('[data-history-id]')?.dataset.historyId;
    bar.style.width = `${Math.min(100, Math.round(state.history[id]?.percent || 0))}%`;
  }
  setupCovers();
}
function switchView(view) {
  activeView = view;
  $('libraryView').hidden = view !== 'library';
  $('seriesView').hidden = view !== 'series';
  $('historyView').hidden = view !== 'history';
  document.querySelectorAll('[data-view]').forEach(el =>
    el.classList.toggle('active', el.dataset.view === view || (view === 'series' && el.dataset.view === 'library'))
  );
  if (view === 'series') { renderSeries(); window.scrollTo({ top: 0 }); }
  else if (view === 'history') renderHistory();
  else setupCovers();
}

function recordSmb(address, connected=false) {
  const item = state.smb.find(x=>x.address===address);
  if(item){item.time=Date.now(); if(connected)item.connectedAt=Date.now();}
  else state.smb.unshift({address,time:Date.now(),connectedAt:connected?Date.now():null});
  state.smb.sort((a,b)=>b.time-a.time); state.smb=state.smb.slice(0,30); state.lastSmb=address; save(); renderSmbHistory();
}
function validateSmb() {
  try { const address=normalizeSmb($('smbAddress').value); $('smbError').textContent=''; return address; }
  catch(error){$('smbError').textContent=error.message; return null;}
}
function showSmb() { $('smbAddress').value=state.lastSmb; $('smbError').textContent=''; renderSmbHistory(); $('smbDialog').showModal(); }
function renderSmbHistory() {
  $('smbHistory').innerHTML=state.smb.map((s,i)=>`<div class="smb-history-row"><button data-smb="${i}"><strong>${esc(displayAddress(s.address))}</strong><small>${s.connectedAt?'最近打开目录 '+dateLabel(s.connectedAt):'已保存地址 · 等待选择挂载目录'}</small></button><button class="icon-button" data-delete-smb="${i}" aria-label="删除此 SMB 地址">${icon('trash')}</button></div>`).join('') || '<p class="muted">还没有保存的地址。</p>';
}

function rememberPosition() {
  if(!reader || reader.restoring) return;
  const {book,chapter,page}=reader;
  const c=book.chapters[chapter];
  const existing=state.history[book.id];
  const record={sourceId:book.sourceId,title:book.title,bookKey:book.key,chapterPath:c.path,chapterTitle:c.title,chapterIndex:chapter,page,pageName:c.pages[page].name,totalPages:c.pages.length,percent:progressFor(book,chapter,page),time:Date.now(),offset:state.settings.mode==='scroll' ? (reader.offset||0) : 0};
  state.history[book.id]=record;
  const libraryId=sourceFor(book.sourceId)?.syncLibraryId;
  // Closing an idle, stale tab must not overwrite another device's newer page.
  if(libraryId && (!existing || progressFingerprint(existing)!==progressFingerprint(record)))cloudSync.mark(libraryId,book.key,record);
  // Save immediately on navigation; throttle continuous scroll writes.
  if(existing?.page===page && state.settings.mode==='scroll') {clearTimeout(historyTimer);historyTimer=setTimeout(save,250);} else save();
}

async function openBook(id, chapterOverride = null) {
  const book=findBook(id);
  if(!book) return toast('请先重新连接这本漫画的目录。');
  if(reader) rememberPosition();
  const history=state.history[id];
  let chapter=chapterOverride ?? (history ? book.chapters.findIndex(c=>c.path.normalize('NFC')===history.chapterPath.normalize('NFC')) : 0);
  chapter=Math.max(0,Math.min(chapter,book.chapters.length-1));
  const page=chapterOverride===null && history && book.chapters[chapter].path.normalize('NFC')===history.chapterPath.normalize('NFC') ? Math.max(0,book.chapters[chapter].pages.findIndex(p=>p.name.normalize('NFC')===history.pageName.normalize('NFC'))) : 0;
  reader={book,chapter,page,offset:chapterOverride===null?(history?.offset||0):0,restoring:false};
  $('reader').hidden=false; $('appShell').inert=true; $('folderInput').inert=true; $('imageInput').inert=true; document.body.style.overflow='hidden';
  $('readerBookTitle').textContent=book.title;
  $('chapterPanel').hidden=true; $('readerSettings').hidden=true;
  setControls(true);
  await renderReader();
  $('readerViewport').focus({preventScroll:true});
}

function imageError(container, retry) {
  container.className='image-error';
  container.replaceChildren();
  const text=document.createElement('p'); text.textContent='图片暂时无法读取。请确认文件或 SMB 共享盘仍然可用。';
  const button=document.createElement('button'); button.textContent='重新读取本页'; button.onclick=retry;
  container.append(text,button);
}
async function renderReader() {
  if(!reader)return;
  const token=++renderToken;
  const {book,chapter}=reader;
  const c=book.chapters[chapter];
  const settings=state.settings;
  scrollObserver?.disconnect(); cancelAnimationFrame(scrollFrame);
  $('reader').classList.toggle('scroll-mode',settings.mode==='scroll');
  $('reader').classList.toggle('paged-mode',settings.mode!=='scroll');
  $('reader').style.setProperty('--page-width',`${settings.width}%`);
  $('readerChapterTitle').textContent=`${c.title} · ${chapter+1} / ${book.chapters.length} 话`;
  document.querySelectorAll('[data-mode]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.mode===settings.mode)));
  $('readingDirection').value=settings.direction; $('coverAlone').checked=settings.coverAlone; $('readerWidth').value=settings.width;
  const hasPrev = chapter > 0 || !!adjacentSeriesBook(book.id, -1);
  const hasNext = chapter < book.chapters.length - 1 || !!adjacentSeriesBook(book.id, 1);
  $('pageRange').max=c.pages.length; $('prevChapter').disabled=!hasPrev; $('nextChapter').disabled=!hasNext;
  $('endNextChapter').disabled=!hasNext; $('endNextChapter').textContent=!hasNext?'已是最后一话':'继续下一话 →';
  $('chapterList').innerHTML=book.chapters.map((ch,i)=>`<button data-chapter="${i}" class="${i===chapter?'active':''}"><span>${esc(ch.title)}</span><small>${ch.pages.length} 页</small></button>`).join('');
  const stage=$('pageStage'); stage.replaceChildren();
  stage.className=`page-stage ${settings.mode==='scroll'?'scroll':`paged ${settings.mode} ${settings.direction}`}`;
  $('chapterEnd').hidden=settings.mode!=='scroll';
  if(settings.mode==='scroll') {
    reader.restoring=true;
    const restorePage=reader.page, restoreOffset=reader.offset||0;
    const placeholders=c.pages.map((page,i)=>{
      const figure=document.createElement('figure'); figure.className='scroll-page'; figure.dataset.page=i;
      const img=document.createElement('img'); img.alt=`${c.title} · 第 ${i+1} 页`; img.decoding='async';
      const caption=document.createElement('figcaption'); caption.textContent=`${i+1} / ${c.pages.length}`;
      figure.append(img,caption); stage.append(figure);
      return figure;
    });
    const loadFigure=async figure=>{
      if(figure.dataset.loaded)return;
      figure.dataset.loaded='true';
      const img=figure.querySelector('img');
      try {
        const url=await pageURL(c.pages[+figure.dataset.page],book.sourceId);
        if(token!==renderToken)return;
        img.src=url;
        await img.decode();
        if(token!==renderToken)return;
        figure.style.minHeight='0';
      } catch {
        if(token===renderToken) {delete figure.dataset.loaded;imageError(figure,()=>{figure.className='scroll-page';figure.replaceChildren(img);loadFigure(figure);});}
      }
    };
    // Decode the saved page first; prior pages stay as lazy placeholders, avoiding eager SMB reads.
    await loadFigure(placeholders[restorePage]);
    if(token!==renderToken)return;
    $('readerViewport').scrollTop=placeholders[restorePage].offsetTop+restoreOffset*placeholders[restorePage].offsetHeight;
    reader.restoring=false;
    scrollObserver=new IntersectionObserver(items=>items.forEach(item=>{if(item.isIntersecting)loadFigure(item.target);}),{root:$('readerViewport'),rootMargin:'1200px 0px'});
    placeholders.forEach(el=>scrollObserver.observe(el));
    // Keep the same visible page as a nearby image changes from placeholder to actual size.
    const resizeObserver=new ResizeObserver(()=>{
      if(token!==renderToken){resizeObserver.disconnect();return;}
      if(reader?.restoring)return;
      const current=placeholders[reader.page];
      if(current && !reader.userScrolling) $('readerViewport').scrollTop=current.offsetTop+(reader.offset||0)*current.offsetHeight;
    });
    placeholders.forEach(el=>resizeObserver.observe(el));
    stage._resizeObserver?.disconnect(); stage._resizeObserver=resizeObserver;
  } else {
    stage._resizeObserver?.disconnect();
    const indices=settings.mode==='spread'?spreadIndices(reader.page,c.pages.length,settings.coverAlone):[reader.page];
    reader.page=indices[0];
    stage.classList.toggle('solo',indices.length===1);
    for(const i of indices){
      const img=document.createElement('img');img.alt=`${c.title} · 第 ${i+1} 页`; img.decoding='async'; stage.append(img);
      try { const url=await pageURL(c.pages[i],book.sourceId); if(token!==renderToken)return; img.src=url; img.onerror=()=>{const box=document.createElement('div');img.replaceWith(box);imageError(box,renderReader);}; }
      catch {if(token!==renderToken)return; const box=document.createElement('div');img.replaceWith(box);imageError(box,renderReader);}
    }
    $('readerViewport').scrollTop=0;
  }
  updateCounter(); rememberPosition();
}

function updateCounter() {
  if(!reader)return;
  const count=reader.book.chapters[reader.chapter].pages.length;
  const indices=state.settings.mode==='spread'?spreadIndices(reader.page,count,state.settings.coverAlone):[reader.page];
  $('pageCounter').textContent=`第 ${indices[0]+1}${indices.length>1?'–'+(indices[1]+1):''} / ${count} 页`;
  $('pageRange').value=reader.page+1;
  const atStart=indices[0]===0, atEnd=indices.at(-1)>=count-1;
  $('leftPage').disabled=state.settings.direction==='rtl'?atEnd:atStart;
  $('rightPage').disabled=state.settings.direction==='rtl'?atStart:atEnd;
}
async function turn(delta) {
  if(!reader)return;
  const c=reader.book.chapters[reader.chapter];
  if(state.settings.mode==='scroll') { $('readerViewport').scrollBy({top:delta*$('readerViewport').clientHeight*.8,behavior:'smooth'}); return; }
  const indices=state.settings.mode==='spread'?spreadIndices(reader.page,c.pages.length,state.settings.coverAlone):[reader.page];
  const next=delta>0?indices.at(-1)+1:indices[0]-1;
  if(next<0) return toast('已经是本话第一页。');
  if(next>=c.pages.length) return toast(reader.chapter<reader.book.chapters.length-1 || adjacentSeriesBook(reader.book.id, 1)?'本话已读完，点击“下一话”继续。':'已读到这本漫画的最后一页。');
  rememberPosition(); reader.page=next; reader.offset=0; await renderReader();
}
async function changeChapter(delta,absolute=false) {
  if(!reader)return;
  const next=absolute?delta:reader.chapter+delta;
  if(!absolute && next>=reader.book.chapters.length){
    const nextVol=adjacentSeriesBook(reader.book.id,1);
    if(nextVol)return openBook(nextVol.id,0);
    return;
  }
  if(!absolute && next<0){
    const prevVol=adjacentSeriesBook(reader.book.id,-1);
    if(prevVol)return openBook(prevVol.id,prevVol.chapters.length-1);
    return;
  }
  if(next<0 || next>=reader.book.chapters.length)return;
  rememberPosition();reader.chapter=next;reader.page=0;reader.offset=0; reader.restoring=true;
  $('chapterPanel').hidden=true; await renderReader();reader.restoring=false;rememberPosition();
}
function closeReader() {
  rememberPosition(); clearTimeout(historyTimer);save();++renderToken;scrollObserver?.disconnect();$('pageStage')._resizeObserver?.disconnect();
  reader=null;$('reader').hidden=true;$('appShell').inert=false;$('folderInput').inert=false;$('imageInput').inert=false;document.body.style.overflow='';
  for(const remote of deferredCloud.values())receiveCloudProgress(remote);
  deferredCloud.clear();cloudSync.sync();
  if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
  renderLibrary();renderHistory();
}
function setControls(show) {
  $('reader').classList.toggle('controls-hidden',!show);$('showControls').hidden=show;
  if(!show){$('readerSettings').hidden=true;$('chapterPanel').hidden=true;}
}

$('readerViewport').addEventListener('scroll',()=>{
  if(!reader || state.settings.mode!=='scroll' || reader.restoring)return;
  cancelAnimationFrame(scrollFrame);
  scrollFrame=requestAnimationFrame(()=>{
    if(!reader)return;
    const viewport=$('readerViewport'), figures=[...$('pageStage').children];
    const y=viewport.scrollTop+Math.min(100,viewport.clientHeight*.15);
    let current=figures[0];for(const f of figures){if(f.offsetTop<=y)current=f;else break;}
    if(!current)return;
    reader.page=+current.dataset.page;
    reader.offset=Math.max(0,Math.min(.99,(viewport.scrollTop-current.offsetTop)/current.offsetHeight));
    updateCounter();rememberPosition();
  });
},{passive:true});
let pointerStart=null;
$('readerViewport').addEventListener('pointerdown',e=>{
  if(e.isPrimary && !e.target.closest('button'))pointerStart={x:e.clientX,y:e.clientY,time:Date.now(),id:e.pointerId,scroll:$('readerViewport').scrollTop};
});
$('readerViewport').addEventListener('pointercancel',()=>{pointerStart=null;});
$('readerViewport').addEventListener('pointerup',e=>{
  if(!pointerStart || !reader || e.pointerId!==pointerStart.id)return;
  const start=pointerStart;pointerStart=null;
  const dx=e.clientX-start.x,dy=e.clientY-start.y,dt=Date.now()-start.time;
  if(state.settings.mode!=='scroll' && Math.abs(dx)>55 && Math.abs(dx)>Math.abs(dy)*1.5 && dt<900){turn((dx<0?1:-1)*(state.settings.direction==='rtl'?-1:1));return;}
  if(Math.abs(dx)<10 && Math.abs(dy)<10 && dt<350 && Math.abs($('readerViewport').scrollTop-start.scroll)<5){
    const rect=$('readerViewport').getBoundingClientRect();
    const ratio=(e.clientX-rect.left)/rect.width;
    if(ratio>.25 && ratio<.75)setControls($('reader').classList.contains('controls-hidden'));
  }
});
$('readerViewport').addEventListener('touchstart',()=>{if(reader)reader.userScrolling=true;},{passive:true});
$('readerViewport').addEventListener('touchend',()=>{if(reader)reader.userScrolling=false;},{passive:true});

document.addEventListener('click',async event=>{
  const target=event.target.closest('button,a'); if(!target)return;
  if(target.hasAttribute('data-import'))return chooseDirectory();
  if(target.dataset.view)return switchView(target.dataset.view);
  if(target.dataset.series)return openSeries(target.dataset.series);
  if(target.dataset.openBook){
    const bookId=target.dataset.openBook, chIdx=+target.dataset.openChapter;
    const h=state.history[bookId], b=findBook(bookId);
    const sameChapter=h && b?.chapters[chIdx]?.path.normalize('NFC')===h.chapterPath?.normalize('NFC');
    return openBook(bookId, sameChapter ? null : chIdx);
  }
  if(target.dataset.book)return openBook(target.dataset.book);
  if(target.dataset.reconnect)return reconnect(target.dataset.reconnect);
  if(target.dataset.syncSource)return showSyncDialog(target.dataset.syncSource);
  if(target.dataset.remove){
    const id=target.dataset.remove;libraries.delete(id);rawSources.delete(id);handles.delete(id);revokeSource(id);state.sources=state.sources.filter(s=>s.id!==id);await dbDelete(id);save();renderLibrary();renderHistory();return toast('已从书架移除目录，漫画文件和阅读足迹仍然保留。');
  }
  if(target.dataset.resume){const id=target.dataset.resume;if(findBook(id))openBook(id);else if(sourceFor(state.history[id]?.sourceId))reconnect(state.history[id].sourceId);else{switchView('library');toast('请选择原来的漫画目录，阅读足迹会自动匹配。');}return;}
  if(target.dataset.forget){delete state.history[target.dataset.forget];save();renderHistory();renderLibrary();return;}
  if(target.hasAttribute('data-smb')){$('smbAddress').value=state.smb[+target.dataset.smb].address;state.lastSmb=$('smbAddress').value;save();return;}
  if(target.hasAttribute('data-delete-smb')){const [removed]=state.smb.splice(+target.dataset.deleteSmb,1);if(state.lastSmb===removed.address)state.lastSmb=state.smb[0]?.address||'';save();renderSmbHistory();return;}
  if(target.dataset.mode){if(!reader)return;rememberPosition();state.settings.mode=target.dataset.mode;save();await renderReader();return;}
  if(target.hasAttribute('data-chapter'))return changeChapter(+target.dataset.chapter,true);
});
$('sourceList').addEventListener('change',event=>{
  const id=event.target.dataset.group;if(!id)return;
  const source=sourceFor(id);source.grouping=event.target.value;
  if(rawSources.has(id)){const list=buildLibrary(rawSources.get(id),source.name,id,source.grouping);libraries.set(id,list);source.bookCount=list.length;}
  save();renderLibrary();
});
for(const id of ['navConnections','mobileConnections','heroSmb']){const button=$(id);if(button)button.onclick=showSmb;}
for(const id of ['helpButton','mobileHelp']){const button=$(id);if(button)button.onclick=()=>$('helpDialog').showModal();}
$('fallbackButton').onclick=()=>chooseDirectory({fallback:true});
$('pickImages').onclick=()=>{$('helpDialog').close();$('imageInput').click();};
$('saveSmb').onclick=()=>{const address=validateSmb();if(address){recordSmb(address);toast('地址已保存在本机。连接系统共享盘后，再选择目录。');}};
$('openSmb').onclick=event=>{const address=validateSmb();if(!address){event.preventDefault();return;}recordSmb(address);event.currentTarget.href=address;};
$('copySmb').onclick=async()=>{const address=validateSmb();if(!address)return;try{await navigator.clipboard.writeText(address);toast('SMB 地址已复制。');}catch{$('smbAddress').select();toast('请长按或使用复制快捷键复制选中的地址。');}};
for(const [id,fallback] of [['pickSmb',false],['pickSmbFallback',true]])$(id).onclick=()=>{const address=validateSmb();if(!address)return;recordSmb(address);$('smbDialog').close();chooseDirectory({fallback,smb:address});};
$('backToLibrary').onclick=()=>switchView('library');
$('seriesOrderBtn').onclick=()=>{seriesReversed=!seriesReversed;renderSeries();};
document.querySelector('.compact-brand')?.addEventListener('click',event=>{event.preventDefault();switchView('library');});
$('search').oninput=()=>{if(activeView!=='library')switchView('library');renderLibrary();};
$('sort').onchange=renderLibrary;
$('closeReader').onclick=closeReader;
$('toggleChapters').onclick=()=>{$('chapterPanel').hidden=!$('chapterPanel').hidden;$('readerSettings').hidden=true;};
$('closeChapters').onclick=()=>{$('chapterPanel').hidden=true;};
$('readerSettingsButton').onclick=()=>{$('readerSettings').hidden=!$('readerSettings').hidden;$('chapterPanel').hidden=true;};
$('showControls').onclick=()=>setControls(true);
$('leftPage').onclick=()=>turn(state.settings.direction==='rtl'?1:-1);
$('rightPage').onclick=()=>turn(state.settings.direction==='rtl'?-1:1);
$('prevChapter').onclick=()=>changeChapter(-1);
$('nextChapter').onclick=() =>changeChapter(1);
$('endNextChapter').onclick=()=>changeChapter(1);
$('pageRange').onchange=async event=>{if(!reader)return;rememberPosition();reader.page=+event.target.value-1;reader.offset=0;await renderReader();};
$('readingDirection').onchange=async event=>{state.settings.direction=event.target.value;save();await renderReader();};
$('coverAlone').onchange=async event=>{state.settings.coverAlone=event.target.checked;save();await renderReader();};
$('readerWidth').oninput=event=>{state.settings.width=+event.target.value;$('reader').style.setProperty('--page-width',`${state.settings.width}%`);save();};
$('fullscreenButton').onclick=async()=>{try{if(document.fullscreenElement)await document.exitFullscreen();else if($('reader').requestFullscreen)await $('reader').requestFullscreen();else toast('当前浏览器不支持全屏；点按中央可隐藏工具栏。');}catch{toast('全屏暂不可用，点按阅读区中央可隐藏工具栏。');}};
document.addEventListener('keydown',event=>{
  if(!reader || event.target.matches('input,select,textarea,button') && event.key!=='Escape')return;
  if(event.key==='Escape'){if(!$('chapterPanel').hidden)$('chapterPanel').hidden=true;else if(!$('readerSettings').hidden)$('readerSettings').hidden=true;else closeReader();}
  else if(event.key==='ArrowLeft'){event.preventDefault();turn(state.settings.direction==='rtl'?1:-1);}
  else if(event.key==='ArrowRight'){event.preventDefault();turn(state.settings.direction==='rtl'?-1:1);}
  else if(event.code==='Space'){event.preventDefault();turn(1);}
});
document.addEventListener('visibilitychange',()=>{if(document.hidden){rememberPosition();save();}else cloudSync.sync();});
window.addEventListener('pagehide',()=>{rememberPosition();save();});

// Self-contained illustrated examples; no copyrighted manga or network requests.
function demoPage(title,chapter,index,palette){
  const [paper,ink,light]=palette;
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="760" height="1080" viewBox="0 0 760 1080"><rect width="760" height="1080" fill="${paper}"/><text x="56" y="65" font-size="16" fill="${ink}" font-family="sans-serif" letter-spacing="4">MANXIA · ORIGINAL READING SAMPLE</text><path d="M55 90h650" stroke="${ink}" opacity=".4"/><text x="56" y="155" font-size="44" fill="${ink}" font-family="serif">${title}</text><text x="58" y="193" font-size="16" fill="${ink}" font-family="sans-serif">第 ${chapter} 话 / 第 ${index+1} 页</text><rect x="55" y="235" width="650" height="330" fill="${light}"/><circle cx="${470+index*13}" cy="345" r="56" fill="${paper}"/><path d="M55 530 220 350 380 520 550 400 705 520v45H55Z" fill="${ink}" opacity=".5"/><path d="M55 565 320 420 550 565" fill="${ink}" opacity=".8"/><rect x="55" y="590" width="310" height="290" fill="none" stroke="${ink}" stroke-width="2"/><rect x="390" y="590" width="315" height="290" fill="${light}"/><path d="M210 880V680m-50 70 50-80 55 85m-86-48 32-59 29 57" fill="none" stroke="${ink}" stroke-width="4"/><circle cx="540" cy="730" r="78" fill="none" stroke="${ink}" stroke-width="2"/><text x="540" y="730" text-anchor="middle" font-size="22" fill="${ink}" font-family="serif">慢慢看。</text><text x="540" y="762" text-anchor="middle" font-size="18" fill="${ink}" font-family="serif">故事还很长。</text><text x="57" y="946" font-size="18" fill="${ink}" font-family="sans-serif">这是阅读器演示页，不是真实漫画内容。</text><text x="57" y="980" font-size="16" fill="${ink}" font-family="sans-serif">试试翻页、切换模式，或跳到下一话。</text><text x="700" y="1040" text-anchor="end" font-size="16" fill="${ink}" font-family="serif">— ${String(index+1).padStart(2,'0')} —</text></svg>`;
  return new Blob([svg],{type:'image/svg+xml'});
}
function loadDemo(notify=true){
  const source={id:'demo-library',name:'漫匣示例书库',demo:true,kind:'demo',grouping:'multiple',pageCount:28,bookCount:2,addedAt:Date.now()};
  if(!sourceFor(source.id))state.sources.push(source);
  const entries=[];
  for(const [title,palette] of [['山间来信',['#eeeade','#3e5f4c','#b9c5ac']],['海边散步',['#e9eced','#455e72','#afc2ca']]]){
    for(const chapter of ['1','2'])for(let i=0;i<7;i++)entries.push({path:`${title}/${chapter}/${i+1}.png`,getFile:async()=>demoPage(title,chapter,i,palette)});
  }
  rawSources.set(source.id,entries);libraries.set(source.id,buildLibrary(entries,source.name,source.id,'multiple'));save();renderLibrary();
  if(notify)toast('已添加原创示例页，可以试试双页、卷轴和下一话。');
}
$('demoButton').onclick=()=>loadDemo();
if($('emptyDemoButton'))$('emptyDemoButton').onclick=()=>loadDemo();
if($('themeToggle'))$('themeToggle').onclick=()=>{
  state.settings.theme = resolvedTheme() === 'dark' ? 'light' : 'dark';
  applyTheme(); save();
};
window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change',()=>{
  if((state.settings.theme||'auto')==='auto')applyTheme();
});
applyTheme();
$('syncButton').onclick=()=>showSyncDialog();
$('syncNow').onclick=()=>cloudSync.sync();
$('syncSource').onchange=event=>{syncSourceId=event.target.value;updateSyncSourceForm();};
$('syncTarget').onchange=event=>{
  const picked=cloudSync.libraries.find(l=>l.id===event.target.value);
  if(picked)$('syncName').value=picked.name;
};
$('bindSync').onclick=async()=>{
  const source=sourceFor(syncSourceId);if(!source)return;
  $('syncError').textContent='';$('bindSync').disabled=true;
  try{
    const syncName=normalizeSyncName($('syncName').value),target=$('syncTarget').value||null;
    const library=await cloudSync.bind(source,syncName,target);await applySyncBinding(source,library,syncName);
    updateSyncSourceForm();await cloudSync.sync();toast(`已绑定同步名称「${library.name}」；其他设备命名为同名即可接续进度。`,6500);
  }catch(error){$('syncError').textContent=error.message;}
  finally{$('bindSync').disabled=false;}
};
$('unbindSync').onclick=()=>{
  const source=sourceFor(syncSourceId);if(!source)return;
  delete source.syncLibraryId;delete source.syncName;source.syncOptOut=true;save();updateSyncSourceForm();renderLibrary();renderSyncStatus(cloudSync.phase);
  toast('已解除这台设备的绑定，云端记录仍然保留。');
};

async function init(){
  // Default to a touch-friendly single page on narrow screens on first visit.
  if(!hasSavedState && window.matchMedia('(max-width:600px)').matches)state.settings.mode='single';
  if(state.sources.some(s=>s.demo))loadDemo(false);
  renderLibrary();renderHistory();
  busy = true;
  try{for(const record of await dbGetAll())if(sourceFor(record.id))handles.set(record.id,record.handle);}catch{/* Safari and private mode can keep metadata without handles. */}
  try {
    const result = await restoreAuthorizedSources({
      sources: [...state.sources], handles, isConnected: id => libraries.has(id),
      onStatus: (id,status) => {sourceStatus.set(id,status);renderSourceRows();},
      load: async (source,handle) => {
        if(!sourceFor(source.id))return false;
        try {
          const {entries,skipped} = await scanHandle(handle);
          if(!sourceFor(source.id) || !entries.length || skipped)return false;
          return await registerSource(entries,handle.name,handle,source.id,source.smb || '');
        } catch(error) {console.warn('目录自动恢复失败',error.name,error.message);throw error;}
      }
    });
    if(result.restored.length)toast(`已自动恢复 ${result.restored.length} 个书库，可以继续阅读。`);
  } finally {busy=false;renderLibrary();renderHistory();}
  if(!storageAvailable)toast('此浏览器限制了本地存储，阅读记录可能无法保留。',7000);
  cloudSync.start();
}
init().catch(()=>toast('本地记录读取失败。可以重新添加漫画目录继续使用。'));
