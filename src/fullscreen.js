// Keeps the page fullscreen (and landscape) on phones. Android browsers drop out of fullscreen whenever a system dialog
// such as the file or folder chooser opens, and a page may only (re-)enter fullscreen from a tap or key press, which
// the chooser can easily outlast. So: remember that fullscreen is wanted, try to return as soon as the chooser closes,
// and if the browser refuses, return on the next tap, with a button as the obvious way to do it.
export class FullscreenKeeper {
  /**
   * @param doc        the document (fullscreenElement, events)
   * @param root       the element to make fullscreen
   * @param lock       (orientation) => Promise, normally screen.orientation.lock (best effort)
   * @param onLost     called when fullscreen was left while we want it (show a "go fullscreen" button)
   * @param onRestored called when we are fullscreen again
   */
  constructor({ doc, root = doc.documentElement, lock = (o) => globalThis.screen?.orientation?.lock?.(o), onLost = () => {}, onRestored = () => {} } = {}) {
    this.doc = doc;
    this.root = root;
    this.lock = lock;
    this.onLost = onLost;
    this.onRestored = onRestored;
    this.wanted = false; // the user started the app in fullscreen, so keep it that way
    this.expectLoss = false; // a system dialog is about to open: the next loss is not the user leaving on purpose
    this._armed = false;
    this._tap = () => this.restore();
    doc.addEventListener('fullscreenchange', () => this._changed());
  }

  get supported() {
    return typeof this.root.requestFullscreen === 'function';
  }

  get isFull() {
    return !!this.doc.fullscreenElement;
  }

  // Go fullscreen and lock landscape. Must be called from a tap or key press (the browser enforces that).
  async enter() {
    if (!this.supported) return false;
    this.wanted = true;
    try {
      await this.root.requestFullscreen({ navigationUI: 'hide' });
    } catch {
      return false; // not allowed right now (no recent tap); the next tap will try again
    }
    try {
      await this.lock('landscape');
    } catch {
      // orientation lock is best effort (not on iOS, and some browsers refuse)
    }
    return true;
  }

  // Call right before opening a system dialog (file or folder chooser) that will knock the page out of fullscreen.
  willOpenDialog() {
    if (this.wanted && this.isFull) this.expectLoss = true;
  }

  // Call after such a dialog closed: try to return right away. Works if the browser still counts the earlier tap.
  async restore() {
    if (!this.wanted || this.isFull) {
      this._disarm();
      return true;
    }
    return this.enter();
  }

  _changed() {
    if (this.isFull) {
      this._disarm();
      this.expectLoss = false;
      this.onRestored();
    } else if (this.wanted) {
      this.onLost();
      // knocked out by a dialog: come back on the next tap anywhere. (If the user left on purpose, only the button.)
      if (this.expectLoss) this._arm();
    }
  }

  _arm() {
    if (this._armed) return;
    this._armed = true;
    for (const type of ['pointerup', 'click', 'keydown']) this.doc.addEventListener(type, this._tap, true);
  }

  _disarm() {
    if (!this._armed) return;
    this._armed = false;
    for (const type of ['pointerup', 'click', 'keydown']) this.doc.removeEventListener(type, this._tap, true);
  }
}
