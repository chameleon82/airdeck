// Cover art of a track, read from the audio file itself (pure parsing, no DOM except the last helper):
//   MP3 (and anything with an ID3v2 tag): the APIC (v2.3/2.4) or PIC (v2.2) frame
//   FLAC: the PICTURE metadata block
//   M4A / MP4 / AAC in an MP4 container: the `covr` atom in moov/udta/meta/ilst
// Only the beginning of a file is read (the tag sits there), so even a long track is quick. Returns { data, mime } or null.
const MAX_TAG = 12 * 1024 * 1024; // a tag bigger than this is not read

const ascii = (u8, from, to) => String.fromCharCode(...u8.subarray(from, to));
const be32 = (u8, o) => ((u8[o] << 24) | (u8[o + 1] << 16) | (u8[o + 2] << 8) | u8[o + 3]) >>> 0;
const syncsafe = (u8, o) => (u8[o] << 21) | (u8[o + 1] << 14) | (u8[o + 2] << 7) | u8[o + 3];

function sniff(data) {
  if (data[0] === 0xff && data[1] === 0xd8) return 'image/jpeg';
  if (data[0] === 0x89 && ascii(data, 1, 4) === 'PNG') return 'image/png';
  if (ascii(data, 0, 3) === 'GIF') return 'image/gif';
  if (ascii(data, 0, 4) === 'RIFF' && ascii(data, 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

const asImage = (data) => {
  const mime = sniff(data);
  return mime ? { data, mime } : null;
};

// Undo "unsynchronisation": every 0xFF 0x00 in the data was an 0xFF (the 0x00 was inserted so no false MP3 sync appears).
// Without this a JPEG, which is full of 0xFF bytes, comes out damaged.
export function deUnsync(u8) {
  const out = new Uint8Array(u8.length);
  let n = 0;
  for (let i = 0; i < u8.length; i++) {
    out[n++] = u8[i];
    if (u8[i] === 0xff && u8[i + 1] === 0) i++;
  }
  return out.subarray(0, n);
}

// ---- ID3v2: the picture frames of a tag (the front cover, type 3, wins; otherwise the first picture)
// `info` (optional) is filled with what was seen: { version, frames: [ids] }, for explaining a missing picture.
export function coverFromId3(tag, info = {}) {
  info.frames = [];
  if (tag.length < 10 || ascii(tag, 0, 3) !== 'ID3') return null;
  const version = tag[3];
  info.version = `2.${version}`;
  const flags = tag[5];
  const size = syncsafe(tag, 6);
  // (version 2.2 and 2.3 unsynchronise the whole tag; 2.4 does it frame by frame)
  const u8 = flags & 0x80 && version < 4 ? Uint8Array.from([...tag.subarray(0, 10), ...deUnsync(tag.subarray(10, Math.min(tag.length, 10 + size)))]) : tag;
  let pos = 10;
  if (flags & 0x40 && version >= 3) pos += version === 4 ? syncsafe(u8, 10) : be32(u8, 10) + 4; // extended header
  const end = flags & 0x80 && version < 4 ? u8.length : Math.min(u8.length, 10 + size);
  const pics = [];
  while (pos + (version === 2 ? 6 : 10) <= end) {
    const id = ascii(u8, pos, pos + (version === 2 ? 3 : 4));
    if (!/^[A-Z0-9]+$/.test(id)) break; // padding
    const len = version === 2 ? (u8[pos + 3] << 16) | (u8[pos + 4] << 8) | u8[pos + 5] : version === 4 ? syncsafe(u8, pos + 4) : be32(u8, pos + 4);
    const body = pos + (version === 2 ? 6 : 10);
    if (len <= 0 || body + len > u8.length) break;
    info.frames.push(id);
    if (id === 'APIC' || id === 'PIC') {
      let frame = u8.subarray(body, body + len);
      if (version === 4) {
        const fflags = u8[pos + 9];
        if (fflags & 0x01) frame = frame.subarray(4); // a data length indicator in front
        if (fflags & 0x02 || flags & 0x80) frame = deUnsync(frame);
      }
      const pic = parsePictureFrame(frame, id === 'PIC');
      if (pic) pics.push(pic);
    }
    pos = body + len;
  }
  const best = pics.find((p) => p.type === 3) ?? pics[0];
  return best ? asImage(best.data) : null;
}

function parsePictureFrame(f, v22) {
  const enc = f[0]; // 0 latin-1, 1 utf-16 with BOM, 2 utf-16be, 3 utf-8
  let i = 1;
  if (v22) i += 3; // a three-letter image format ("JPG")
  else {
    while (i < f.length && f[i] !== 0) i++; // the mime type, null-terminated
    i++;
  }
  const type = f[i++];
  // the description: terminated by one zero byte (latin-1, utf-8) or two aligned zero bytes (utf-16)
  if (enc === 1 || enc === 2) {
    while (i + 1 < f.length && !(f[i] === 0 && f[i + 1] === 0)) i += 2;
    i += 2;
  } else {
    while (i < f.length && f[i] !== 0) i++;
    i++;
  }
  if (i >= f.length) return null;
  return { type, data: f.subarray(i) };
}

// ---- FLAC: "fLaC", then metadata blocks (a 4-byte header: last-flag + type, 24-bit length); type 6 is a picture
export function coverFromFlac(u8) {
  if (u8.length < 8 || ascii(u8, 0, 4) !== 'fLaC') return null;
  let pos = 4;
  const pics = [];
  for (;;) {
    if (pos + 4 > u8.length) break;
    const last = u8[pos] & 0x80;
    const type = u8[pos] & 0x7f;
    const len = (u8[pos + 1] << 16) | (u8[pos + 2] << 8) | u8[pos + 3];
    const body = pos + 4;
    if (body + len > u8.length) break;
    if (type === 6) {
      const b = u8.subarray(body, body + len);
      const picType = be32(b, 0);
      const mimeLen = be32(b, 4);
      const descLen = be32(b, 8 + mimeLen);
      const dataLen = be32(b, 8 + mimeLen + 4 + descLen + 16);
      const start = 8 + mimeLen + 4 + descLen + 16 + 4;
      if (start + dataLen <= b.length) pics.push({ type: picType, data: b.subarray(start, start + dataLen) });
    }
    pos = body + len;
    if (last) break;
  }
  const best = pics.find((p) => p.type === 3) ?? pics[0];
  return best ? asImage(best.data) : null;
}

// ---- MP4 / M4A: atoms are [size(4) type(4) ...]; the cover is moov > udta > meta > ilst > covr > data
function findAtom(u8, from, to, name) {
  let pos = from;
  while (pos + 8 <= to) {
    let size = be32(u8, pos);
    const type = ascii(u8, pos + 4, pos + 8);
    let head = 8;
    if (size === 1) {
      size = be32(u8, pos + 12); // a 64-bit size: the low half is enough for our limits
      head = 16;
    } else if (size === 0) size = to - pos;
    if (size < head) return null;
    if (type === name) return { start: pos + head, end: Math.min(to, pos + size) };
    pos += size;
  }
  return null;
}

export function coverFromMp4(u8) {
  const moov = findAtom(u8, 0, u8.length, 'moov');
  if (!moov) return null;
  const udta = findAtom(u8, moov.start, moov.end, 'udta');
  if (!udta) return null;
  const meta = findAtom(u8, udta.start, udta.end, 'meta');
  if (!meta) return null;
  const ilst = findAtom(u8, meta.start + 4, meta.end, 'ilst'); // `meta` has 4 bytes of version and flags first
  if (!ilst) return null;
  const covr = findAtom(u8, ilst.start, ilst.end, 'covr');
  if (!covr) return null;
  const data = findAtom(u8, covr.start, covr.end, 'data');
  if (!data) return null;
  return asImage(u8.subarray(data.start + 8, data.end)); // 8 bytes: the data type and a locale
}

// What the first bytes of the file are, then the right parser.
export function parseCover(u8) {
  if (ascii(u8, 0, 3) === 'ID3') return coverFromId3(u8);
  if (ascii(u8, 0, 4) === 'fLaC') return coverFromFlac(u8);
  if (u8.length > 12 && ascii(u8, 4, 8) === 'ftyp') return coverFromMp4(u8);
  return null;
}

// Read the cover art out of a File. For an MP4 the `moov` atom can be at the end of the file, so atoms are walked with
// small reads until it is found.
export async function extractCover(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const tag = ascii(head, 0, 3);
    if (tag === 'ID3') {
      const total = 10 + syncsafe(head, 6);
      if (total > MAX_TAG) return null;
      return coverFromId3(new Uint8Array(await file.slice(0, total).arrayBuffer()));
    }
    if (ascii(head, 0, 4) === 'fLaC') return coverFromFlac(new Uint8Array(await file.slice(0, Math.min(file.size, MAX_TAG)).arrayBuffer()));
    if (ascii(head, 4, 8) === 'ftyp') {
      let pos = 0;
      while (pos + 8 <= file.size) {
        const h = new Uint8Array(await file.slice(pos, pos + 16).arrayBuffer());
        let size = be32(h, 0);
        let headLen = 8;
        if (size === 1) {
          size = be32(h, 12);
          headLen = 16;
        } else if (size === 0) size = file.size - pos;
        if (size < headLen) return null;
        if (ascii(h, 4, 8) === 'moov') {
          if (size > MAX_TAG) return null;
          return coverFromMp4(new Uint8Array(await file.slice(pos, pos + size).arrayBuffer()));
        }
        pos += size;
      }
    }
  } catch {
    // an unreadable file simply has no cover
  }
  return null;
}

// Why a file shows no cover, in a few words (for the "loaded" message).
export async function explainNoCover(file) {
  try {
    const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
    const kind = ascii(head, 0, 3) === 'ID3' ? 'ID3' : ascii(head, 0, 4) === 'fLaC' ? 'FLAC' : ascii(head, 4, 8) === 'ftyp' ? 'MP4' : null;
    if (!kind) return 'no tag at the start of the file';
    if (kind === 'ID3') {
      const total = 10 + syncsafe(head, 6);
      if (total > MAX_TAG) return `the tag is too big (${(total / 1048576).toFixed(0)} MB)`;
      const info = {};
      coverFromId3(new Uint8Array(await file.slice(0, total).arrayBuffer()), info);
      return `ID3v${info.version ?? '?'} tag with ${info.frames.length} frames (${info.frames.slice(0, 8).join(' ')}) but no picture`;
    }
    return `a ${kind} file with no picture`;
  } catch {
    return 'the file could not be read';
  }
}

// A cover picture as something drawable (an ImageBitmap, at most `max` px on a side). Resolves null when the picture
// can't be decoded.
export async function loadCoverImage(source, max = 512) {
  try {
    const blob = source instanceof Blob ? source : new Blob([source.data], { type: source.mime });
    if (typeof createImageBitmap !== 'function') return null;
    const probe = await createImageBitmap(blob);
    const k = Math.min(1, max / Math.max(probe.width, probe.height));
    if (k === 1) return probe;
    try {
      const small = await createImageBitmap(blob, { resizeWidth: Math.round(probe.width * k), resizeHeight: Math.round(probe.height * k), resizeQuality: 'medium' });
      probe.close?.();
      return small;
    } catch {
      return probe; // the resize option is not supported: the full-size picture does the job
    }
  } catch {
    return null;
  }
}
