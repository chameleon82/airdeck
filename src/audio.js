// Audio graph: two worklet decks -> per-channel 3-band EQ + fader -> crossfader gains -> master.
import { estimateBpm } from './bpm.js';
import { computePeaks } from './waveform.js';
import { extractCover, loadCoverImage, explainNoCover } from './cover.js';
import { EQ_KEYS, eqDb, trimDb, dbToGain, colorFilter, crossfadeGains, faderGain, masterGain } from './mixer.js';

export class Deck {
  constructor(ctx, out) {
    this.ctx = ctx;
    this.node = new AudioWorkletNode(ctx, 'deck', { outputChannelCounts: [2] });
    this.node.connect(out);
    this.node.port.onmessage = ({ data }) => {
      if (data.type === 'ended') {
        // the track played to its end: stopped and back at the start, ready to play again
        this.pos = 0;
        this.posAt = performance.now();
        this.setPlaying(false);
      } else if (data.type === 'pos') {
        this.pos = data.pos;
        this.rate = data.rate;
        this.posAt = performance.now();
      }
    };
    this.sampleRate = ctx.sampleRate;
    this.pos = 0; // samples (last reported by worklet)
    this.posAt = 0; // when it was reported
    this.cuePoint = 0; // seconds: where CUE returns to
    this.duration = 0; // seconds: the loaded track's length
    this.trackFile = null; // the File of the track loaded from the library (null for the demo loops)
    this.wave = null; // the loaded track's waveform overview (see waveform.js), for the centre display
    this.rate = 0;
    this.playing = false;
    this.title = ''; // what is loaded, shown on the deck
    this.loadedAt = -Infinity; // when the last track was loaded from the library
    this.loading = null; // title of the track being decoded, while that is happening
    this.bpm = null; // the loaded track's tempo (an estimate for your own files, exact for the demo loops), or null
    this.bpmExact = false;
    this.beat = null; // { bpm, offset }: the track's beat grid (a beat falls at offset + n * 60 / bpm seconds), or null
    this.cover = null; // the loaded track's cover picture (an ImageBitmap) for the record's label, or null
    this.coverNote = ''; // what happened with the cover on the last load (shown in the "loaded" message)
    this.error = null; // why the last load failed, if it did
    this._last = { grabbed: false, jogRate: 0, pitch: 0, nudge: 0, drag: 0 };
  }

  load(buffer) {
    const channels = [];
    for (let c = 0; c < Math.min(2, buffer.numberOfChannels); c++) {
      channels.push(buffer.getChannelData(c).slice());
    }
    this.sampleRate = buffer.sampleRate;
    this.wave = computePeaks(channels, buffer.sampleRate); // before the channels are handed over to the worklet
    this.duration = channels[0].length / buffer.sampleRate;
    this.pos = 0;
    this.node.port.postMessage(
      { type: 'load', channels },
      channels.map((c) => c.buffer),
    );
  }

  async loadFile(file) {
    this.load(await this.ctx.decodeAudioData(await file.arrayBuffer()));
  }

  // Load a track chosen from the library: the deck stops at once (the old track does not play on while the new one is
  // read), the old track is replaced and the position goes back to the start. If the file can't be decoded the old track stays and `error` says so. Returns true on success.
  async loadTrack(file, title) {
    this.loading = title;
    this.error = null;
    this.setPlaying(false); // the old track stops the moment a new one is chosen, not when the new one has been decoded
    try {
      const buffer = await this.ctx.decodeAudioData(await file.arrayBuffer());
      this.load(buffer);
      const est = estimateBpm([buffer.getChannelData(0)], buffer.sampleRate);
      this.bpm = est?.bpm ?? null;
      this.beat = est?.grid ?? null;
      this.bpmExact = false;
      this.title = title;
      this.trackFile = file;
      this.cover?.close?.();
      this.cover = null;
      // the picture inside the file, if there is one (otherwise the label stays as it is); the track is loaded either way
      const art = await extractCover(file);
      if (art) {
        this.cover = await loadCoverImage(art);
        this.coverNote = this.cover ? `cover found (${art.mime.replace('image/', '')}, ${Math.round(art.data.length / 1024)} KB)` : `a ${art.mime.replace('image/', '')} picture was found but could not be shown`;
      } else this.coverNote = `no cover: ${await explainNoCover(file)}`;
      this.loadedAt = performance.now();
      return true;
    } catch (err) {
      this.error = `can't load "${title}": ${err?.message || 'unsupported audio'}`;
      return false;
    } finally {
      this.loading = null;
    }
  }

  control(c) {
    this._last = c;
    this.node.port.postMessage({ type: 'ctrl', ...c, playing: this.playing });
  }

  setPlaying(v) {
    this.playing = v;
    this.control(this._last);
  }

  // CUE: stop and go back to the cue point (the start of the track).
  cue() {
    this.setPlaying(false);
    this.pos = this.cuePoint * this.sampleRate;
    this.posAt = performance.now();
    this.node.port.postMessage({ type: 'seek', pos: this.pos });
  }

  togglePlay() {
    this.setPlaying(!this.playing);
  }

  // Where the track is now, in seconds: the last reported position carried forward at the current speed, so a display
  // that redraws more often than the worklet reports still moves smoothly.
  get time() {
    const ahead = this.playing ? Math.min(0.1, (performance.now() - this.posAt) / 1000) * this.rate : 0;
    return this.pos / this.sampleRate + ahead;
  }

  // Platter angle in radians (clockwise positive) at 33 1/3 RPM, derived from the audio position.
  get angle() {
    return (this.pos / this.sampleRate) * ((2 * Math.PI * 33.333) / 60);
  }
}

export class Mixer {
  constructor(ctx) {
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.connect(ctx.destination);
    this.masterMeter = makeMeter(ctx, this.master);
    this.channels = [0, 1].map(() => {
      const filter = (type, freq, Q = 0.9) => {
        const f = ctx.createBiquadFilter();
        f.type = type;
        f.frequency.value = freq;
        f.Q.value = Q;
        return f;
      };
      const input = ctx.createGain(); // deck output, scaled by TRIM
      const hi = filter('highshelf', 3500);
      const mid = filter('peaking', 1000);
      const lo = filter('lowshelf', 250);
      const lowpass = filter('lowpass', 22000, 1.2); // COLOR knob: left half
      const highpass = filter('highpass', 20, 1.2); // COLOR knob: right half
      const vol = ctx.createGain();
      input.connect(lo).connect(mid).connect(hi).connect(lowpass).connect(highpass).connect(vol).connect(this.master);
      return { input, bands: [hi, mid, lo], lowpass, highpass, vol, meter: makeMeter(ctx, vol) };
    });
    this._lvl = { ch: [-90, -90], master: -90 };
  }

  apply(state) {
    const t = this.ctx.currentTime;
    const set = (param, v) => param.setTargetAtTime(v, t, 0.02);
    const xf = crossfadeGains(state.xfader, state);
    this.channels.forEach((ch, i) => {
      const c = state.ch[i];
      set(ch.input.gain, dbToGain(trimDb(c.trim)));
      EQ_KEYS.forEach((k, b) => set(ch.bands[b].gain, eqDb(c[k])));
      const { lowpass, highpass } = colorFilter(c.color);
      set(ch.lowpass.frequency, lowpass);
      set(ch.highpass.frequency, highpass);
      set(ch.vol.gain, faderGain(c.fader) * xf[i]);
    });
    set(this.master.gain, masterGain(state.master));
  }

  // Peak levels in dB with simple meter ballistics (instant attack, slow release).
  levels() {
    const fall = (cur, next) => Math.max(next, cur - 1.5);
    this._lvl.ch = this.channels.map((ch, i) => fall(this._lvl.ch[i], peakDb(ch.meter)));
    this._lvl.master = fall(this._lvl.master, peakDb(this.masterMeter));
    return this._lvl;
  }
}

function makeMeter(ctx, source) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 256;
  source.connect(analyser);
  return { analyser, buf: new Float32Array(analyser.fftSize) };
}

function peakDb({ analyser, buf }) {
  analyser.getFloatTimeDomainData(buf);
  let peak = 0;
  for (const s of buf) peak = Math.max(peak, Math.abs(s));
  return peak > 0 ? 20 * Math.log10(peak) : -90;
}

export async function createAudio() {
  const ctx = new AudioContext({ latencyHint: 'interactive' });
  ctx.resume(); // iOS starts contexts suspended; resuming right here, inside the Start tap, is what lets sound play
  await ctx.audioWorklet.addModule(new URL('./deck-worklet.js', import.meta.url));
  const mixer = new Mixer(ctx);
  const decks = mixer.channels.map((ch) => new Deck(ctx, ch.input));
  const sr = ctx.sampleRate;
  const [a, b] = await Promise.all([
    renderDemoTrack(sr, { bpm: 120, notes: [43.65, 43.65, 51.91, 58.27], snare: false }),
    renderDemoTrack(sr, { bpm: 126, notes: [55, 55, 65.41, 49], snare: true }),
  ]);
  decks[0].load(a);
  decks[1].load(b);
  decks[0].title = 'Demo loop A';
  decks[1].title = 'Demo loop B';
  decks[0].bpm = 120;
  decks[1].bpm = 126;
  decks.forEach((d) => (d.bpmExact = true));
  decks[0].beat = { bpm: 120, offset: 0 };
  decks[1].beat = { bpm: 126, offset: 0 };
  return { ctx, mixer, decks };
}

// 16 bars: kick, off-beat hat, bass stab (optional snare on 2/4). Gives two distinct tracks to mix without files.
async function renderDemoTrack(sampleRate, { bpm, notes, snare }) {
  const beat = 60 / bpm;
  const beats = 64;
  const ctx = new OfflineAudioContext(2, Math.ceil(sampleRate * beat * beats), sampleRate);

  const master = ctx.createGain();
  master.gain.value = 0.8;
  master.connect(ctx.destination);

  const noise = ctx.createBuffer(1, sampleRate, sampleRate);
  const nd = noise.getChannelData(0);
  for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;

  const hit = (t, type, freq, vol, len) => {
    const src = ctx.createBufferSource();
    src.buffer = noise;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + len);
    src.connect(f).connect(g).connect(master);
    src.start(t);
    src.stop(t + len + 0.01);
  };

  for (let b = 0; b < beats; b++) {
    const t = b * beat;

    const kick = ctx.createOscillator();
    const kg = ctx.createGain();
    kick.frequency.setValueAtTime(150, t);
    kick.frequency.exponentialRampToValueAtTime(40, t + 0.12);
    kg.gain.setValueAtTime(1, t);
    kg.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    kick.connect(kg).connect(master);
    kick.start(t);
    kick.stop(t + 0.4);

    hit(t + 0.5 * beat, 'highpass', 7000, 0.25, 0.05);
    if (snare && b % 2 === 1) hit(t, 'bandpass', 1800, 0.6, 0.15);

    const bt = t + 0.5 * beat;
    const bass = ctx.createOscillator();
    bass.type = 'sawtooth';
    bass.frequency.value = notes[Math.floor(b / 4) % notes.length] * 2;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 600;
    const bg = ctx.createGain();
    bg.gain.setValueAtTime(0.3, bt);
    bg.gain.exponentialRampToValueAtTime(0.001, bt + 0.4);
    bass.connect(lp).connect(bg).connect(master);
    bass.start(bt);
    bass.stop(bt + 0.45);
  }
  return ctx.startRendering();
}
