export const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export const isImage = name => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name) && !name.split('/').some(p => p.startsWith('.'));
export const naturalSort = (a, b) => collator.compare(a, b);
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const chapterLike = name => /^(?:\d+|第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[卷册话集回部篇]|(?:ch(?:apter)?|vol(?:ume)?|ep(?:isode)?|part)\s*\.?\s*\d+|(?:卷|册|话|集)\s*(?:\d+|[一二三四五六七八九十百千]+)|(?:[上中下]册|番外篇?|外传|序章|终章)$)/i.test(String(name ?? '').trim());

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

const EXPLICIT_VOLUME_RE = /^(.*?)[\s._\-—–]*?(?:[\[【(（]\s*((?:第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[卷册话集回部篇]|(?:vol(?:ume)?|ch(?:apter)?|ep(?:isode)?|part|tome|v)\s*\.?\s*\d+(?:\.\d+)?|(?:卷|册|话|集)\s*(?:\d+|[一二三四五六七八九十百千]+)|[上中下]册|番外篇?|外传|完结篇|全一?[卷册]|\d+(?:\.\d+)?))\s*[\]】)）]|((?:第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[卷册话集回部篇]|(?:vol(?:ume)?|ch(?:apter)?|ep(?:isode)?|part|tome)\s*\.?\s*\d+(?:\.\d+)?|(?<=[\s._\-—–])v\s*\.?\s*\d+(?:\.\d+)?|(?<=[\s._\-—–])(?:卷|册|话|集)\s*(?:\d+|[一二三四五六七八九十百千]+)|(?<=[\s._\-—–])(?:[上中下]册|番外篇?|外传|完结篇))))\s*$/i;
const SEPARATED_NUMBER_RE = /^(.*?)[\s._\-—–]+(\d{1,4}(?:\.\d+)?)\s*$/;

export function splitSeriesAndVolume(rawTitle) {
  const title = nfc(String(rawTitle ?? '').trim());
  const explicit = title.match(EXPLICIT_VOLUME_RE);
  if (explicit) {
    const base = explicit[1].trim().replace(/[\s._\-—–]+$/, '');
    const volume = (explicit[2] || explicit[3] || '').trim();
    if (base && volume) return { seriesTitle: base, volumeLabel: volume, explicit: true };
  }
  const separated = title.match(SEPARATED_NUMBER_RE);
  if (separated) {
    const base = separated[1].trim().replace(/[\s._\-—–]+$/, '');
    const volume = separated[2].trim();
    if (base && volume) return { seriesTitle: base, volumeLabel: volume, explicit: false };
  }
  return { seriesTitle: title, volumeLabel: '', explicit: false };
}

export function groupSeries(books) {
  const parsed = books.map(book => ({ book, ...splitSeriesAndVolume(book.title) }));
  const baseCounts = new Map();
  for (const entry of parsed) {
    const k = entry.seriesTitle.toLowerCase();
    baseCounts.set(k, (baseCounts.get(k) || 0) + 1);
  }
  const groups = new Map();
  for (const entry of parsed) {
    const candidateKey = entry.seriesTitle.toLowerCase();
    const useSplit = entry.explicit || (entry.volumeLabel && (baseCounts.get(candidateKey) || 0) >= 2);
    const seriesTitle = useSplit ? entry.seriesTitle : nfc(entry.book.title.trim());
    const volumeLabel = useSplit ? entry.volumeLabel : '';
    const key = seriesTitle.toLowerCase();
    let group = groups.get(key);
    if (!group) {
      group = { id: key, title: seriesTitle, entries: [] };
      groups.set(key, group);
    }
    group.entries.push({ book: entry.book, volumeLabel });
  }
  const result = [];
  for (const group of groups.values()) {
    group.entries.sort((a, b) => naturalSort(a.volumeLabel || a.book.title, b.volumeLabel || b.book.title));
    const mergedBooks = group.entries.map(e => e.book);
    const items = [];
    let hasSections = false;
    if (group.entries.length === 1) {
      const { book } = group.entries[0];
      for (let i = 0; i < book.chapters.length; i++) {
        const ch = book.chapters[i];
        items.push({
          bookId: book.id,
          bookTitle: book.title,
          chapterIndex: i,
          title: ch.title,
          sectionTitle: '',
          pageCount: ch.pages.length,
          coverPage: ch.pages[0],
          sourceId: book.sourceId,
        });
      }
    } else {
      for (const { book, volumeLabel } of group.entries) {
        const volTitle = volumeLabel || book.title;
        if (book.chapters.length === 1) {
          const ch = book.chapters[0];
          items.push({
            bookId: book.id,
            bookTitle: book.title,
            chapterIndex: 0,
            title: ch.path && !volumeLabel ? `${book.title} · ${ch.title}` : volTitle,
            sectionTitle: '',
            pageCount: ch.pages.length,
            coverPage: ch.pages[0],
            sourceId: book.sourceId,
          });
        } else {
          hasSections = true;
          for (let i = 0; i < book.chapters.length; i++) {
            const ch = book.chapters[i];
            items.push({
              bookId: book.id,
              bookTitle: book.title,
              chapterIndex: i,
              title: ch.title,
              sectionTitle: volTitle,
              pageCount: ch.pages.length,
              coverPage: ch.pages[0],
              sourceId: book.sourceId,
            });
          }
        }
      }
    }
    const pageCount = mergedBooks.reduce((sum, b) => sum + b.pageCount, 0);
    result.push({
      id: group.id,
      title: group.title,
      books: mergedBooks,
      items,
      hasSections,
      pageCount,
      coverBook: mergedBooks[0],
    });
  }
  return result.sort((a, b) => naturalSort(a.title, b.title));
}
