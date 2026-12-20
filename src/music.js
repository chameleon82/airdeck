// Connects the music library, the on-screen track browser and the decks. Pure logic apart from what it is handed
// (decks, a size function), so it is tested in node. main.js feeds it hand gestures (the mapper's `ui` output) and
// mouse / touch / keyboard input, and reads back what to draw.
import { TrackBrowser, hitBrowser, trackKey } from './library.js';
import { layout } from './gestures.js';

export const PLAYED_SECONDS = 30; // a track counts as played once this many seconds of it have been listened to
const PLAYED_SHORT_SHARE = 0.5; // (a track shorter than twice that: half of it)
const DRAG_PX = 8; // a pointer that moves further than this between press and release is scrolling, not tapping

export class MusicController {
  /** @param decks objects with loadTrack(file, title), title, loading   @param size () => ({ w, h }) of the stage */
  constructor({ decks, size }) {
    this.decks = decks;
    this.size = size;
    this.tracks = [];
    this.browser = new TrackBrowser();
    this.hoverRow = null;
    this._pointer = null;
    this.onLoad = null; // (deck, title, ok) called when a load from the browser finishes
    this.played = new Set(); // keys of the tracks played this session (at least PLAYED_SHARE of them listened to)
    this._listen = [];
  }

  get open() {
    return this.browser.open;
  }

  get geometry() {
    const { w, h } = this.size();
    return layout(w, h).browser;
  }

  setTracks(tracks) {
    this.tracks = tracks;
    this.browser.count = tracks.length;
    this.browser.scrollBy(0); // re-clamp
  }

  openFor(deck) {
    if (this.open) return;
    this.hoverRow = null;
    this.browser.show(deck, this.tracks.length, this.geometry.visible);
    // start with the track that is loaded in this deck in view (in the middle of the list)
    const file = this.decks[deck].trackFile;
    const at = file ? this.tracks.findIndex((t) => trackKey(t.file) === trackKey(file)) : -1;
    if (at >= 0) this.browser.scrollBy(at - (this.browser.visible - 1) / 2);
  }

  // Call every frame: counts how much of each deck's track has really been listened to (playing forward, not jumps or
  // scrubbing), and marks the track as played once PLAYED_SECONDS of it have been heard.
  tick() {
    this.decks.forEach((d, i) => {
      const st = (this._listen[i] ??= { key: null, last: 0, sec: 0, done: false });
      const key = d.trackFile ? trackKey(d.trackFile) : null;
      const now = d.time ?? 0;
      if (key !== st.key) Object.assign(st, { key, sec: 0, done: key ? this.played.has(key) : false });
      else if (key && d.playing && d.duration > 0) {
        const dt = now - st.last;
        if (dt > 0 && dt < 1.5) st.sec += dt;
      }
      st.last = now;
      if (key && !st.done && d.duration > 0 && st.sec >= Math.min(PLAYED_SECONDS, PLAYED_SHORT_SHARE * d.duration)) {
        this.played.add(key);
        st.done = true;
      }
    });
  }

  isPlayed(track) {
    return !!track.file && this.played.has(trackKey(track.file));
  }

  close() {
    this.browser.close();
    this._pointer = null;
  }

  // What the gesture mapper needs while the browser is open (it then ignores the rest of the device).
  mapperView() {
    return this.open ? { count: this.tracks.length, scroll: this.browser.scroll } : null;
  }

  // The hand-gesture output of the mapper (state.ui): scroll drag, taps on tracks, button presses.
  applyUi(ui) {
    if (!this.open) return;
    if (ui.scroll) this.browser.scrollBy(ui.scroll);
    for (const press of ui.presses) this._button(press);
    for (const row of ui.picks) if (this.open) this.pick(row);
    this.hoverRow = ui.hoverRow;
  }

  _button(id) {
    if (id === 'close') this.close();
    else if (id === 'up') this.browser.page(-1);
    else if (id === 'down') this.browser.page(1);
  }

  // Load track `row` into the deck the browser was opened for, and close the browser. Resolves true on success.
  pick(row) {
    const track = this.tracks[row];
    if (!this.open || !track) return Promise.resolve(false);
    const deck = this.decks[this.browser.deck];
    const index = this.browser.deck;
    this.close();
    return deck.loadTrack(track.file, track.title).then((ok) => {
      this.onLoad?.(index, track.title, ok);
      return ok;
    });
  }

  // ---- mouse / touch: tap a track or button, drag to scroll
  pointerDown(x, y) {
    if (!this.open) return false;
    this._pointer = { y0: y, scroll0: this.browser.scroll, x, y, dragged: false };
    return true;
  }

  pointerMove(x, y) {
    const p = this._pointer;
    if (!p) return this.hoverAt(x, y);
    if (Math.abs(y - p.y0) > DRAG_PX) p.dragged = true;
    if (p.dragged) this.browser.scroll = Math.min(this.browser.maxScroll, Math.max(0, p.scroll0 - (y - p.y0) / this.geometry.rowH));
  }

  pointerUp(x, y) {
    const p = this._pointer;
    this._pointer = null;
    if (!p || p.dragged || !this.open) return;
    const { w, h } = this.size();
    const hit = hitBrowser(w, h, p.x, p.y, this.browser.scroll, this.tracks.length);
    if (hit?.kind === 'row') this.pick(hit.index);
    else if (hit?.kind === 'button') this._button(hit.id);
  }

  // A click or tap on the device itself (hands are the main way, but a mouse or finger should work too): EJECT opens
  // the track browser for that deck; START/STOP is returned for the caller to act on. Returns what was hit, or null.
  tapDevice(x, y) {
    if (this.open) return null;
    const { w, h } = this.size();
    const inside = (r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
    const decks = layout(w, h).decks;
    for (let i = 0; i < decks.length; i++) {
      if (inside(decks[i].eject)) {
        this.openFor(i);
        return { kind: 'eject', deck: i };
      }
      if (inside(decks[i].play)) return { kind: 'play', deck: i };
      if (inside(decks[i].cue)) return { kind: 'cue', deck: i };
      if (inside(decks[i].time)) return { kind: 'time', deck: i };
      if (inside(decks[i].mode)) return { kind: 'mode', deck: i };
    }
    return null;
  }

  hoverAt(x, y) {
    if (!this.open) return;
    const { w, h } = this.size();
    const hit = hitBrowser(w, h, x, y, this.browser.scroll, this.tracks.length);
    this.hoverRow = hit?.kind === 'row' ? hit.index : null;
  }

  wheel(deltaY) {
    if (!this.open) return false;
    this.browser.scrollBy(deltaY / this.geometry.rowH / 2);
    return true;
  }

  // Keyboard: Esc closes, arrows scroll, Page keys page. Returns true when the key was used.
  key(code) {
    if (!this.open) return false;
    if (code === 'Escape') this.close();
    else if (code === 'ArrowUp') this.browser.scrollBy(-1);
    else if (code === 'ArrowDown') this.browser.scrollBy(1);
    else if (code === 'PageUp') this.browser.page(-1);
    else if (code === 'PageDown') this.browser.page(1);
    else return false;
    return true;
  }

  // What to draw (null when closed).
  renderState() {
    if (!this.open) return null;
    const deck = this.decks[this.browser.deck];
    return {
      deck: this.browser.deck,
      tracks: this.tracks,
      scroll: this.browser.scroll,
      hoverRow: this.hoverRow,
      loadedTitle: deck.title,
      // for a row: 'loaded' (in this deck), 'played' (this session), or null
      rowState: (t) => {
        if (deck.trackFile && t.file && trackKey(t.file) === trackKey(deck.trackFile)) return 'loaded';
        return this.isPlayed(t) ? 'played' : null;
      },
      loading: null,
    };
  }
}
