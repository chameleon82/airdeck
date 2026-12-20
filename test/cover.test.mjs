import test from 'node:test';
import assert from 'node:assert/strict';
import { coverFromId3, coverFromFlac, coverFromMp4, parseCover, extractCover } from '../src/cover.js';

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 0xff, 0xd9]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);
const bytes = (...parts) => Uint8Array.from(parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : [...p])));
const be32 = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const syncsafe = (n) => [(n >> 21) & 127, (n >> 14) & 127, (n >> 7) & 127, n & 127];

// ---- ID3v2
function id3(version, frames) {
  const body = bytes(...frames);
  return bytes('ID3', [version, 0, 0], syncsafe(body.length), body);
}
const apic = (version, { mime = 'image/jpeg', type = 3, desc = '', data = JPEG, enc = 0 } = {}) => {
  const payload = bytes([enc], mime, [0], [type], desc, enc === 1 ? [0, 0] : [0], data);
  return bytes('APIC', version === 4 ? syncsafe(payload.length) : be32(payload.length), [0, 0], payload);
};

test('ID3v2.3: reads the front cover from an APIC frame', () => {
  const tag = id3(3, [bytes('TIT2', be32(6), [0, 0], [0], 'Hello'), apic(3)]);
  const pic = coverFromId3(tag);
  assert.equal(pic.mime, 'image/jpeg');
  assert.deepEqual([...pic.data], [...JPEG]);
});

test('ID3v2.4 (syncsafe sizes) and a utf-16 description', () => {
  const pic = coverFromId3(id3(4, [apic(4, { enc: 1, desc: String.fromCharCode(0xff, 0xfe, 0x63, 0x00), data: PNG, mime: 'image/png', type: 3 })]));
  assert.equal(pic?.mime, 'image/png');
});

test('ID3v2.2: the PIC frame has a three-letter format', () => {
  const payload = bytes([0], 'JPG', [3], [0], JPEG);
  const frame = bytes('PIC', [(payload.length >> 16) & 255, (payload.length >> 8) & 255, payload.length & 255], payload);
  assert.equal(coverFromId3(id3(2, [frame]))?.mime, 'image/jpeg');
});

test('the front cover wins over other pictures', () => {
  const tag = id3(3, [apic(3, { type: 4, data: PNG, mime: 'image/png' }), apic(3, { type: 3 })]);
  assert.equal(coverFromId3(tag).mime, 'image/jpeg');
});

test('no picture, padding or a damaged tag give nothing (never throw)', () => {
  assert.equal(coverFromId3(id3(3, [bytes('TIT2', be32(2), [0, 0], [0], 'x'), new Uint8Array(20)])), null);
  assert.equal(coverFromId3(bytes('ID3')), null);
  assert.equal(coverFromId3(bytes('ID3', [3, 0, 0], syncsafe(500), 'APIC', be32(9999), [0, 0])), null);
  assert.equal(parseCover(bytes('RIFF', new Array(30).fill(0))), null);
});

// ---- FLAC
function flac(blocks) {
  const out = ['fLaC'];
  blocks.forEach(([type, body], i) => out.push([(i === blocks.length - 1 ? 0x80 : 0) | type, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255], body));
  return bytes(...out);
}
const flacPicture = (type, data, mime = 'image/jpeg') => bytes(be32(type), be32(mime.length), mime, be32(0), be32(10), be32(10), be32(24), be32(0), be32(data.length), data);

test('FLAC: reads the PICTURE block', () => {
  const file = flac([[0, new Uint8Array(34)], [6, flacPicture(3, PNG, 'image/png')]]);
  const pic = coverFromFlac(file);
  assert.equal(pic.mime, 'image/png');
  assert.deepEqual([...pic.data], [...PNG]);
  assert.equal(parseCover(file).mime, 'image/png');
});

// ---- MP4
const atom = (name, ...parts) => {
  const body = bytes(...parts);
  return bytes(be32(8 + body.length), name, body);
};
test('M4A: reads covr inside moov/udta/meta/ilst', () => {
  const data = atom('data', be32(13), be32(0), JPEG);
  const moov = atom('moov', atom('udta', atom('meta', be32(0), atom('ilst', atom('covr', data)))));
  const file = bytes(atom('ftyp', 'M4A ', be32(0)), moov);
  assert.equal(coverFromMp4(file).mime, 'image/jpeg');
  assert.equal(parseCover(file).mime, 'image/jpeg');
  const noCover = bytes(atom('ftyp', 'M4A ', be32(0)), atom('moov', atom('udta', atom('meta', be32(0), atom('ilst')))));
  assert.equal(coverFromMp4(noCover), null);
});

// ---- from a File
test('extractCover reads only what it needs from a File, for each format', async () => {
  const mp3 = new Blob([id3(3, [apic(3)]), new Uint8Array(1000)]);
  assert.equal((await extractCover(mp3)).mime, 'image/jpeg');
  assert.equal((await extractCover(new Blob([flac([[6, flacPicture(3, JPEG)]])]))).mime, 'image/jpeg');
  const data = atom('data', be32(13), be32(0), JPEG);
  const m4a = new Blob([atom('ftyp', 'M4A ', be32(0)), atom('mdat', new Uint8Array(500)), atom('moov', atom('udta', atom('meta', be32(0), atom('ilst', atom('covr', data)))))]);
  assert.equal((await extractCover(m4a)).mime, 'image/jpeg', 'moov after the audio data');
  assert.equal(await extractCover(new Blob([new Uint8Array(100)])), null);
  assert.equal(await extractCover(new Blob([])), null);
});

// ---- real-world tag quirks
const unsync = (u8) => Uint8Array.from([...u8].flatMap((b, i, a) => (b === 0xff && (a[i + 1] === undefined || a[i + 1] === 0 || a[i + 1] >= 0xe0) ? [0xff, 0] : [b])));
const BIG_JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0xff, 0x00, 0xff, 0xdb, 7, 7, 0xff, 0xd9]);

test('ID3v2.3 with the whole tag unsynchronised: the 0xFF 0x00 pairs are undone', () => {
  const body = bytes(apic(3, { data: BIG_JPEG }));
  const stored = unsync(body);
  assert.ok(stored.length > body.length, 'the test tag really was unsynchronised');
  const tag = bytes('ID3', [3, 0, 0x80], syncsafe(stored.length), stored);
  const pic = coverFromId3(tag);
  assert.ok(pic, 'found');
  assert.deepEqual([...pic.data], [...BIG_JPEG]);
});

test('ID3v2.4: a frame with a data length indicator and its own unsynchronisation', () => {
  const inner = bytes([0], 'image/jpeg', [0], [3], [0], BIG_JPEG);
  const stored = unsync(inner);
  const payload = bytes(syncsafe(inner.length), stored); // the 4-byte data length indicator first
  const frame = bytes('APIC', syncsafe(payload.length), [0, 0x03], payload); // format flags: data length indicator + unsynchronisation
  const pic = coverFromId3(id3(4, [frame]));
  assert.ok(pic, 'found');
  assert.deepEqual([...pic.data], [...BIG_JPEG]);
});

test('explainNoCover says what the tag holds', async () => {
  const { explainNoCover } = await import('../src/cover.js');
  const tag = id3(3, [bytes('TIT2', be32(6), [0, 0], [0], 'Hello'), bytes('TPE1', be32(4), [0, 0], [0], 'Art')]);
  assert.match(await explainNoCover(new Blob([tag, new Uint8Array(50)])), /ID3v2\.3 tag with 2 frames \(TIT2 TPE1\) but no picture/);
  assert.match(await explainNoCover(new Blob([new Uint8Array(100)])), /no tag at the start/);
});
