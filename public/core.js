export const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
export const isImage = name => /\.(jpe?g|png|webp|gif|avif|bmp)$/i.test(name) && !name.split('/').some(p => p.startsWith('.'));
export const naturalSort = (a, b) => collator.compare(a, b);
export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const chapterLike = name => /^(?:\d+|第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[卷册话集回部篇]|(?:ch(?:apter)?|vol(?:ume)?|ep(?:isode)?|part)\s*\.?\s*\d+|(?:卷|册|话|集)\s*(?:\d+|[一二三四五六七八九十百千]+)|(?:[上中下]册|番外篇?|外传|序章|终章)$)/i.test(String(name ?? '').trim());

// Entries only contain relative paths and lazy file getters, never file contents.
const nfc = s => (/^[\x00-\x7f]*$/.test(s) ? s : s.normalize('NFC'));

const EXPLICIT_VOLUME_RE = /^(.*?)[\s._\-—–]*?(?:[\[【(（]\s*((?:第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[卷册话集回部篇]|(?:vol(?:ume)?|ch(?:apter)?|ep(?:isode)?|part|tome|v)\s*\.?\s*\d+(?:\.\d+)?|(?:卷|册|话|集)\s*(?:\d+|[一二三四五六七八九十百千]+)|[上中下]册|番外篇?|外传|完结篇|全一?[卷册]|\d+(?:\.\d+)?))\s*[\]】)）]|((?:第\s*(?:\d+|[一二三四五六七八九十百千]+)\s*[卷册话集回部篇]|(?:vol(?:ume)?|ch(?:apter)?|ep(?:isode)?|part|tome)\s*\.?\s*\d+(?:\.\d+)?|(?<=[\s._\-—–])v\s*\.?\s*\d+(?:\.\d+)?|(?<=[\s._\-—–])(?:卷|册|话|集)\s*(?:\d+|[一二三四五六七八九十百千]+)|(?<=[\s._\-—–])(?:[上中下]册|番外篇?|外传|完结篇))))\s*$/i;
const SEPARATED_NUMBER_RE = /^(.*?)[\s._\-—–]+(\d{1,4}(?:\.\d+)?)\s*$/;
const VOLUME_NUM_RE = /(?:第\s*(\d+(?:\.\d+)?)\s*[卷册话集回部篇]?|(?:vol(?:ume)?|ch(?:apter)?|ep(?:isode)?|part|tome|v)\s*\.?\s*(\d+(?:\.\d+)?)|(?:卷|册|话|集)\s*(\d+(?:\.\d+)?)|[\[【(（]\s*(\d+(?:\.\d+)?)\s*[\]】)）]|(?:^|[\s._\-—–]+)(\d+(?:\.\d+)?)\s*$)/i;

function extractVolumeNumber(label) {
  const m = String(label ?? '').trim().match(VOLUME_NUM_RE);
  if (!m) return null;
  const raw = m[1] || m[2] || m[3] || m[4] || m[5];
  if (raw === undefined) return null;
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function compareVolumes(a, b) {
  const na = extractVolumeNumber(a);
  const nb = extractVolumeNumber(b);
  if (na !== null && nb !== null && na !== nb) return na - nb;
  return naturalSort(a, b);
}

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

function detectSingleSeriesRoot(tops) {
  if (!tops.length) return { single: false, seriesTitle: '' };
  if (tops.every(chapterLike)) return { single: true, seriesTitle: '' };
  if (tops.length < 2) return { single: false, seriesTitle: '' };
  let sharedKey = '';
  let sharedTitle = '';
  for (const name of tops) {
    if (chapterLike(name)) continue;
    const parsed = splitSeriesAndVolume(name);
    if (!parsed.volumeLabel) return { single: false, seriesTitle: '' };
    const k = parsed.seriesTitle.toLowerCase();
    if (!sharedKey) {
      sharedKey = k;
      sharedTitle = parsed.seriesTitle;
    } else if (sharedKey !== k) {
      return { single: false, seriesTitle: '' };
    }
  }
  return sharedKey ? { single: true, seriesTitle: sharedTitle } : { single: false, seriesTitle: '' };
}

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
  const rootDetection = grouping === 'auto' && !rootHasPages ? detectSingleSeriesRoot(tops) : { single: false, seriesTitle: '' };
  const singleBook = grouping === 'single' || (grouping === 'auto' && (rootHasPages || rootDetection.single));
  const resolvedRootTitle = rootDetection.seriesTitle || rootName;
  const series = new Map();
  const chapterMaps = new Map();
  for (const image of images) {
    const parts = image.path.split('/');
    const hasSubdir = parts.length > 1;
    const title = singleBook || !hasSubdir ? resolvedRootTitle : parts.shift();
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
      let chapterTitle = chapterPath || '单行本';
      if (singleBook && rootDetection.seriesTitle && chapterPath && !chapterPath.includes('/')) {
        const parsed = splitSeriesAndVolume(chapterPath);
        if (parsed.volumeLabel && parsed.seriesTitle.toLowerCase() === rootDetection.seriesTitle.toLowerCase()) {
          chapterTitle = /^\d+(?:\.\d+)?$/.test(parsed.volumeLabel) ? `第 ${parsed.volumeLabel} 册` : parsed.volumeLabel;
        }
      }
      chapter = { path: chapterPath, title: chapterTitle, pages: [] };
      cmap.set(chapterPath, chapter);
      book.chapters.push(chapter);
    }
    chapter.pages.push({ ...image, name });
  }
  for (const book of series.values()) {
    book.chapters.sort((a, b) => (rootDetection.seriesTitle ? compareVolumes(a.title, b.title) : naturalSort(a.path, b.path)));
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

export function groupSeries(books) {
  const parsed = books.map(book => ({ book, isChapterOnly: chapterLike(book.title), ...splitSeriesAndVolume(book.title) }));
  const baseCounts = new Map();
  const sourceSeries = new Map();
  for (const entry of parsed) {
    if (entry.isChapterOnly) continue;
    const k = entry.seriesTitle.toLowerCase();
    baseCounts.set(k, (baseCounts.get(k) || 0) + 1);
    let set = sourceSeries.get(entry.book.sourceId);
    if (!set) { set = new Map(); sourceSeries.set(entry.book.sourceId, set); }
    set.set(k, entry.seriesTitle);
  }
  const groups = new Map();
  for (const entry of parsed) {
    const candidateKey = entry.seriesTitle.toLowerCase();
    const sameSourceMap = sourceSeries.get(entry.book.sourceId);
    let seriesTitle;
    let volumeLabel;
    if (entry.isChapterOnly && sameSourceMap && sameSourceMap.size === 1) {
      seriesTitle = [...sameSourceMap.values()][0];
      volumeLabel = nfc(entry.book.title.trim());
    } else {
      const useSplit = entry.explicit || (entry.volumeLabel && (baseCounts.get(candidateKey) || 0) >= 2);
      seriesTitle = useSplit ? entry.seriesTitle : nfc(entry.book.title.trim());
      volumeLabel = useSplit ? entry.volumeLabel : '';
    }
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
    group.entries.sort((a, b) => compareVolumes(a.volumeLabel || a.book.title, b.volumeLabel || b.book.title));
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
