// The music library: audio files the user picked, and the model behind the on-screen track browser.
// Pure logic (no DOM), so it can be tested in node. The browser's picture is drawn in skin.js, and hand and
// pointer input arrive through gestures.js / main.js.
import { layout, rowAt } from './gestures.js';

export const AUDIO_EXT = /\.(mp3|wav|wave|m4a|aac|ogg|oga|opus|flac|weba|webm|aif|aiff|mp4)$/i;

export const isAudioFile = (file) => AUDIO_EXT.test(file.name) || (file.type ?? '').startsWith('audio/');

// "01_Daft_Punk-Around_the_World.mp3" -> "01 Daft Punk-Around the World"
export const trackTitle = (filename) => filename.replace(AUDIO_EXT, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();

// Who a file is, whichever File object it comes in (choosing the folder again gives new objects): name, size, date.
export const trackKey = (file) => `${file.name}|${file.size}|${file.lastModified ?? ''}`;

const trackOf = (file, folder) => ({ file, name: file.name, title: trackTitle(file.name), folder });

// Natural, case-insensitive order by folder then name ("track 2" before "track 10").
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const sortTracks = (tracks) => [...tracks].sort((a, b) => collator.compare(a.folder, b.folder) || collator.compare(a.title, b.title));

// From an <input type="file" multiple webkitdirectory>: each File carries its folder in webkitRelativePath.
export function tracksFromFileList(files) {
  const out = [];
  for (const file of files) {
    if (!isAudioFile(file)) continue;
    const parts = (file.webkitRelativePath || '').split('/');
    out.push(trackOf(file, parts.length > 2 ? parts.slice(1, -1).join(' / ') : ''));
  }
  return sortTracks(out);
}

// From a File System Access API directory handle (showDirectoryPicker): walk it recursively.
export async function tracksFromDirectory(handle, { maxDepth = 6, maxTracks = 5000 } = {}) {
  const out = [];
  async function walk(dir, trail, depth) {
    for await (const entry of dir.values()) {
      if (out.length >= maxTracks) break;
      if (entry.kind === 'file') {
        if (AUDIO_EXT.test(entry.name)) out.push(trackOf(await entry.getFile(), trail.join(' / ')));
      } else if (entry.kind === 'directory' && depth < maxDepth && !entry.name.startsWith('.')) {
        await walk(entry, [...trail, entry.name], depth + 1);
      }
    }
  }
  await walk(handle, [], 0);
  return sortTracks(out);
}

// ---------------------------------------------------------------- the browser model

export class TrackBrowser {
  constructor() {
    this.open = false;
    this.deck = 0;
    this.scroll = 0; // in rows, fractional while dragging
    this.visible = 1; // rows that fit on screen (set from the layout)
    this.count = 0;
  }

  show(deck, count, visible) {
    this.open = true;
    this.deck = deck;
    this.count = count;
    this.visible = visible;
    this.scroll = 0;
  }

  close() {
    this.open = false;
  }

  get maxScroll() {
    return Math.max(0, this.count - this.visible);
  }

  scrollBy(rows) {
    this.scroll = Math.min(this.maxScroll, Math.max(0, this.scroll + rows));
  }

  page(direction) {
    this.scrollBy(direction * Math.max(1, this.visible - 1));
  }

  // The row index under a y coordinate (or null if outside the list).
  rowAt(y, geometry) {
    return rowAt(y, geometry, this.scroll, this.count);
  }
}

// What is at (x, y) on the browser panel: a track row, a button, the empty list area, or nothing.
export function hitBrowser(w, h, x, y, scroll, count) {
  const g = layout(w, h).browser;
  for (const [id, r] of Object.entries(g.buttons)) {
    if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) return { kind: 'button', id };
  }
  const inList = x >= g.list.x0 && x <= g.list.x1 && y >= g.list.y0 && y < g.list.y1;
  if (!inList) return null;
  const row = rowAt(y, g, scroll, count);
  return row === null ? { kind: 'list' } : { kind: 'row', index: row };
}
