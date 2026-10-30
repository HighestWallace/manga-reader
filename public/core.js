export const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export const isImage = name => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name) && !name.split('/').some(p => p.startsWith('.'));
export const naturalSort = (a, b) => collator.compare(a, b);
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const chapterLike = name => /^(?:(?:第\s*)?\d+|(?:ch(?:apter)?|vol(?:ume)?|ep(?:isode)?)\s*\d+)/i.test(name);

// Entries only contain relative paths and lazy file getters, never file contents.
export function buildLibrary(entries, rootName, sourceId, grouping = 'auto') {
  rootName=rootName.normalize('NFC');
  const images = entries.filter(e => isImage(e.path)).map(e => ({ ...e, path: e.path.replaceAll('\\', '/').normalize('NFC') }));
  const tops = [...new Set(images.map(e => e.path.split('/')[0]))];
  const rootHasPages = images.some(e => !e.path.includes('/'));
  const singleBook = grouping === 'single' || (grouping === 'auto' && (rootHasPages || tops.every(chapterLike)));
  const series = new Map();
  for (const image of images) {
    const parts = image.path.split('/');
    const title = singleBook || parts.length === 1 ? rootName : parts.shift();
    const name = parts.pop();
    const chapterPath = parts.join('/');
    const key = singleBook || image.path.split('/').length === 1 ? '.' : title;
    if (!series.has(key)) series.set(key, { id: `${sourceId}::${key}`, sourceId, title, key, chapters: [] });
    const book = series.get(key);
    let chapter = book.chapters.find(c => c.path === chapterPath);
    if (!chapter) {
      chapter = { path: chapterPath, title: chapterPath || '单行本', pages: [] };
      book.chapters.push(chapter);
    }
    chapter.pages.push({ ...image, name });
  }
  for (const book of series.values()) {
    book.chapters.sort((a, b) => naturalSort(a.path, b.path));
    for (const chapter of book.chapters) chapter.pages.sort((a, b) => naturalSort(a.name, b.name));
    book.pageCount = book.chapters.reduce((n, c) => n + c.pages.length, 0);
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
