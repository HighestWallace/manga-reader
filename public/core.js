export const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export const isImage = name => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name) && !name.split('/').some(p => p.startsWith('.'));
export const naturalSort = (a, b) => collator.compare(a, b);
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const chapterLike = name => /^(?:(?:第\s*)?\d+|(?:ch(?:apter)?|vol(?:ume)?|ep(?:isode)?)\s*\d+)/i.test(name);

// Entries only contain relative paths and lazy file getters, never file contents.
const nfc = s => (/^[\x00-\x7f]*$/.test(s) ? s : s.normalize('NFC'));

export function buildLibrary(entries, rootName, sourceId, grouping = 'auto') {
  rootName = nfc(rootName);
  const images = [];
  for (const e of entries) {
    if (!isImage(e.path)) continue;
    images.push({ ...e, path: nfc(e.path.includes('\\') ? e.path.replaceAll('\\', '/') : e.path) });
  }
  const topSet = new Set();
  let rootHasPages = false;
  for (const e of images) {
    const slash = e.path.indexOf('/');
    if (slash === -1) {
      rootHasPages = true;
      topSet.add(e.path);
    } else {
      topSet.add(e.path.slice(0, slash));
    }
  }
  const tops = [...topSet];
  const singleBook = grouping === 'single' || (grouping === 'auto' && (rootHasPages || tops.every(chapterLike)));
  const series = new Map();
  const chapterMaps = new Map();
  for (const image of images) {
    const parts = image.path.split('/');
    const hasSubdir = parts.length > 1;
    const title = singleBook || !hasSubdir ? rootName : parts.shift();
    const name = parts.pop();
    const chapterPath = parts.join('/');
    const key = singleBook || !hasSubdir ? '.' : title;
    let book = series.get(key);
    let cmap = chapterMaps.get(key);
    if (!book) {
      book = { id: `${sourceId}::${key}`, sourceId, title, key, chapters: [] };
      cmap = new Map();
      series.set(key, book);
      chapterMaps.set(key, cmap);
    }
    let chapter = cmap.get(chapterPath);
    if (!chapter) {
      chapter = { path: chapterPath, title: chapterPath || '单行本', pages: [] };
      cmap.set(chapterPath, chapter);
      book.chapters.push(chapter);
    }
    chapter.pages.push({ ...image, name });
  }
  for (const book of series.values()) {
    book.chapters.sort((a, b) => naturalSort(a.path, b.path));
    let total = 0;
    for (const chapter of book.chapters) {
      chapter.pages.sort((a, b) => naturalSort(a.name, b.name));
      total += chapter.pages.length;
    }
    book.pageCount = total;
  }
  return [...series.values()].sort((a, b) => naturalSort(a.title, b.title));
}

export function spreadIndices(page, count, coverAlone = true) {
  if (!count) return [];
  const p = Math.min(Math.max(Math.trunc(page) || 0, 0), count - 1);
  const start = coverAlone ? (p === 0 ? 0 : p - ((p - 1) % 2)) : p - p % 2;
  return coverAlone && start === 0 ? [0] : [start, start + 1].filter(i => i < count);
}

export function normalizeSmb(input) {
  const value = input.trim().replace(/^\\\\/, 'smb://').replaceAll('\\', '/');
  const url = new URL(value.includes('://') ? value : `smb://${value}`);
  if (url.protocol !== 'smb:' || !url.hostname || url.username || url.password || url.search || url.hash) throw new Error('请输入不含用户名、密码的 SMB 地址，例如 smb://192.168.1.10/Comics');
  if (!url.pathname || url.pathname === '/') throw new Error('请包含共享文件夹名称，例如 smb://192.168.1.10/Comics');
  return `smb://${url.host}${url.pathname.replace(/\/$/, '')}`;
}

export function progressFor(book, chapter, page, fraction = 0) {
  const before = book.chapters.slice(0, chapter).reduce((n, c) => n + c.pages.length, 0);
  return Math.min(100, Math.round(((before + page + 1 + fraction) / book.pageCount) * 100));
}
