// AudioWorklet deck: fractional read head over an in-memory buffer, forward and reverse.
class DeckProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ch = [];
    this.len = 0;
    this.pos = 0;
    this.rate = 0;
    this.grabbed = false;
    this.jogRate = 0;
    this.pitch = 0;
    this.nudge = 0;
    this.drag = 0; // 0..1: a hand dragging the record (vinyl mode); 1 stops it
    this.playing = false;
    this.blocks = 0;
    this.port.onmessage = ({ data }) => {
      if (data.type === 'load') {
        this.ch = data.channels;
        this.len = this.ch[0].length;
        this.pos = 0;
      } else if (data.type === 'seek') {
        this.pos = Math.min(Math.max(0, data.pos), Math.max(0, this.len - 1));
        this.rate = 0; // from a standstill: nothing carries on from the old position
      } else if (data.type === 'ctrl') {
        // after the track has ended the deck stays stopped until the page has seen it: an older "playing" must not restart it
        if (this.ended) {
          if (!data.playing) this.ended = false;
          else data = { ...data, playing: false };
        }
        this.grabbed = data.grabbed;
        this.jogRate = data.jogRate;
        this.pitch = data.pitch;
        this.nudge = data.nudge;
        this.drag = data.drag ?? 0;
        this.playing = data.playing;
      }
    };
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const n = out[0].length;
    if (!this.len) return true;

    const target = this.grabbed ? this.jogRate : this.playing ? (1 + this.pitch + this.nudge) * (1 - this.drag) : 0;
    // fast follow while a hand holds the record, slow ramp (~150 ms) when it lets go
    const k = this.grabbed ? 0.35 : this.nudge !== 0 || this.drag !== 0 ? 0.1 : 0.02;
    const r0 = this.rate;
    const r1 = r0 + (target - r0) * k;
    this.rate = r1;

    const left = this.ch[0];
    const right = this.ch[1] || left;
    let finished = false;
    for (let i = 0; i < n; i++) {
      const r = r0 + ((r1 - r0) * i) / n;
      let p = this.pos;
      const i0 = Math.floor(p);
      const f = p - i0;
      const a = Math.min(this.len - 1, Math.max(0, i0));
      const b = Math.min(this.len - 1, a + 1);
      out[0][i] = left[a] + (left[b] - left[a]) * f;
      if (out[1]) out[1][i] = right[a] + (right[b] - right[a]) * f;
      p += r;
      if (p >= this.len) {
        if (this.grabbed) p = this.len - 1; // a hand holding the record at the very end keeps it there
        else {
          // the track has played to its end: stop, and be ready at the beginning
          finished = true;
          p = 0;
          for (let j = i + 1; j < n; j++) {
            out[0][j] = 0;
            if (out[1]) out[1][j] = 0;
          }
        }
      } else if (p < 0) p = 0; // scratched back past the start: it stops there
      this.pos = p;
      if (finished) break;
    }
    if (finished) {
      this.ended = true;
      this.playing = false;
      this.rate = 0;
      this.port.postMessage({ type: 'ended' });
    }

    if (++this.blocks % 6 === 0) {
      this.port.postMessage({ type: 'pos', pos: this.pos, rate: this.rate });
    }
    return true;
  }
}

registerProcessor('deck', DeckProcessor);
