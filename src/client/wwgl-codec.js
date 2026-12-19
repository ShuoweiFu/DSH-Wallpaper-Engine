/* WebWallGL codec: LZ4 and Wallpaper Engine TEX containers.
 *
 * The renderer is deliberately split from the scene model: this file has no
 * DOM and no WebGL calls, so the same parsers can be exercised in Node and the
 * browser. Every number read here is little endian, as in the package format.
 */
const WWGL = (window.__DSH_WWGL = window.__DSH_WWGL || {});
WWGL.version = '0.1.0';

/** @param {Uint8Array} src @param {number} size */
WWGL.lz4 = function lz4(src, size) {
  const dst = new Uint8Array(size);
  let ip = 0;
  let op = 0;
  const end = src.length;
  while (ip < end) {
    const token = src[ip++];
    let literals = token >>> 4;
    if (literals === 15) {
      for (;;) {
        const extra = src[ip++];
        literals += extra;
        if (extra !== 255) break;
      }
    }
    if (op + literals > size || ip + literals > end) throw new Error('lz4: literal run out of bounds');
    for (let i = 0; i < literals; i++) dst[op++] = src[ip++];
    if (ip >= end) break;
    const offset = src[ip] | (src[ip + 1] << 8);
    ip += 2;
    if (!offset || offset > op) throw new Error('lz4: bad match offset');
    let match = (token & 15) + 4;
    if (match === 19) {
      for (;;) {
        const extra = src[ip++];
        match += extra;
        if (extra !== 255) break;
      }
    }
    if (op + match > size) throw new Error('lz4: match overruns output');
    for (let i = 0; i < match; i++) dst[op] = dst[op - offset], op++;
  }
  if (op !== size) throw new Error('lz4: expected ' + size + ' bytes, produced ' + op);
  return dst;
};

const TEX_FORMATS = {
  0: { name: 'rgba', bytes: 4 },
  4: { name: 'dxt5', bytes: 1, block: 16, fourCC: 'DXT5' },
  6: { name: 'dxt3', bytes: 1, block: 16, fourCC: 'DXT3' },
  7: { name: 'dxt1', bytes: 1, block: 8, fourCC: 'DXT1' },
  8: { name: 'rg', bytes: 2 },
  9: { name: 'r', bytes: 1 }
};

function u32(bytes, offset) {
  return (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;
}

function i32(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
}

/** @param {ArrayBuffer|Uint8Array} input */
WWGL.parseTex = function parseTex(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const text = (start, length) => String.fromCharCode.apply(null, bytes.subarray(start, start + length));
  if (text(0, 8) !== 'TEXV0005') throw new Error('not a TEXV0005 texture');
  if (text(9, 8) !== 'TEXI0001') throw new Error('unsupported TEXI block at byte 9');
  const formatId = i32(bytes, 18);
  const format = TEX_FORMATS[formatId] || { name: 'unknown(' + formatId + ')', bytes: 0 };
  const flags = i32(bytes, 22);
  const width = i32(bytes, 26);
  const height = i32(bytes, 30);
  const frameWidth = i32(bytes, 34);
  const frameHeight = i32(bytes, 38);
  const tint = u32(bytes, 42);
  const magic = text(46, 4);
  if (magic !== 'TEXB') throw new Error('missing TEXB block at byte 46');
  const version = text(50, 4);
  if (!/^000[1-4]$/.test(version)) throw new Error('unsupported TEXB version ' + version);
  // TEXB0004 condition variants insert a NUL-terminated JSON condition before
  // the encoded payload. The image itself is still a plain PNG/JPEG stream.
  if (version === '0004' && bytes[79] === 0x7b) {
    let nul = 79;
    const limit = Math.min(bytes.length, 79 + 8192);
    while (nul < limit && bytes[nul] !== 0) nul++;
    const scanEnd = Math.min(bytes.length - 8, nul + 65536);
    for (let i = nul + 1; i < scanEnd; i++) {
      const png = bytes[i] === 0x89 && bytes[i + 1] === 0x50 && bytes[i + 2] === 0x4e && bytes[i + 3] === 0x47;
      const jpg = bytes[i] === 0xff && bytes[i + 1] === 0xd8 && bytes[i + 2] === 0xff;
      if (!png && !jpg) continue;
      const mime = png ? 'image/png' : 'image/jpeg';
      const mipWidth = frameWidth || width;
      const mipHeight = frameHeight || height;
      return {
        version,
        formatId,
        format: format.name,
        bytesPerPixel: format.bytes,
        blockBytes: format.block || 0,
        flags,
        width,
        height,
        frameWidth: mipWidth,
        frameHeight: mipHeight,
        tint,
        conditional: text(79, nul - 79),
        mips: [{
          width: mipWidth,
          height: mipHeight,
          compression: 0,
          rawSize: 0,
          storedSize: bytes.length - i,
          data: bytes.subarray(i),
          jpeg: mime === 'image/jpeg',
          encoded: true,
          mime
        }]
      };
    }
  }
  let pointer = 55;
  const header = [];
  let mipCount = 0;
  let compressed = 0;
  if (version === '0001') {
    header.push(i32(bytes, pointer), i32(bytes, pointer + 4), i32(bytes, pointer + 8), i32(bytes, pointer + 12), i32(bytes, pointer + 16));
    pointer += 20;
    mipCount = 1;
  } else if (version === '0002') {
    header.push(i32(bytes, pointer), i32(bytes, pointer + 4), i32(bytes, pointer + 8), i32(bytes, pointer + 12), i32(bytes, pointer + 16), i32(bytes, pointer + 20), i32(bytes, pointer + 24));
    pointer += 28;
    mipCount = -1;
  } else if (version === '0003') {
    mipCount = i32(bytes, pointer + 8);
    header.push(i32(bytes, pointer), i32(bytes, pointer + 4), mipCount, width, height, i32(bytes, pointer + 20), i32(bytes, pointer + 24), i32(bytes, pointer + 28));
    pointer += 32;
  } else {
    mipCount = i32(bytes, pointer + 12);
    header.push(i32(bytes, pointer), i32(bytes, pointer + 4), i32(bytes, pointer + 8), mipCount, width, height, i32(bytes, pointer + 24), i32(bytes, pointer + 28), i32(bytes, pointer + 32));
    pointer += 36;
  }
  if (version === '0001') {
    compressed = 0;
  } else if (version === '0002') {
    compressed = header[4];
  } else if (version === '0003') {
    compressed = header[5];
  } else {
    compressed = header[6];
  }

  /** @typedef {{ width:number,height:number,compression:number,rawSize:number,storedSize:number,data:Uint8Array,jpeg:boolean,encoded:boolean,mime:string }} Mip */
  /** @type {Mip[]} */
  const mips = [];
  let index = 0;
  for (;;) {
    let w;
    let h;
    let comp;
    let raw;
    let stored;
    if (index === 0) {
      if (version === '0001') {
        w = header[2];
        h = header[3];
        comp = 0;
        raw = header[4];
        stored = header[4];
      } else if (version === '0002') {
        w = header[2];
        h = header[3];
        comp = compressed;
        raw = header[5];
        stored = header[6];
      } else if (version === '0003') {
        w = header[3];
        h = header[4];
        comp = compressed;
        raw = header[6];
        stored = header[7];
      } else {
        w = header[4];
        h = header[5];
        comp = compressed;
        raw = header[7];
        stored = header[8];
      }
    } else {
      if (pointer + 20 > bytes.length) break;
      w = i32(bytes, pointer);
      h = i32(bytes, pointer + 4);
      comp = i32(bytes, pointer + 8);
      raw = i32(bytes, pointer + 12);
      stored = i32(bytes, pointer + 16);
      pointer += 20;
      if (!w || !h || w < 0 || h < 0 || stored < 0) break;
    }
    if (mipCount >= 0 && index >= mipCount) break;
    const end = pointer + stored;
    if (stored < 0 || end > bytes.length) throw new Error('texture mip ' + index + ' is truncated');
    const payload = bytes.subarray(pointer, end);
    pointer = end;
    let data = payload;
    let encoded = false;
    let mime = '';
    if (comp === 1) {
      data = WWGL.lz4(payload, raw);
    } else if (raw === 0 && stored >= 8) {
      if (payload[0] === 0xff && payload[1] === 0xd8) {
        encoded = true;
        mime = 'image/jpeg';
      } else if (payload[0] === 0x89 && payload[1] === 0x50 && payload[2] === 0x4e && payload[3] === 0x47) {
        encoded = true;
        mime = 'image/png';
      }
    }
    if (comp === 0 && !encoded && raw > 0 && stored !== raw && stored > 0) {
      // Some old packages store the raw payload size but pad/truncate the data.
      data = payload.subarray(0, Math.min(stored, raw));
    }
    mips.push({ width: w, height: h, compression: comp, rawSize: raw, storedSize: stored, data, jpeg: mime === 'image/jpeg', encoded, mime });
    index++;
    if (mipCount < 0 && pointer >= bytes.length) break;
    if (mipCount >= 0 && index >= mipCount) break;
  }
  if (!mips.length) throw new Error('texture contains no mips');
  return {
    version,
    formatId,
    format: format.name,
    bytesPerPixel: format.bytes,
    blockBytes: format.block || 0,
    flags,
    width,
    height,
    frameWidth: frameWidth || width,
    frameHeight: frameHeight || height,
    tint,
    mips
  };
};

/** Decode one block-compressed image into straight RGBA8. */
function decodeDxt(data, width, height, kind) {
  const out = new Uint8Array(width * height * 4);
  const blockSize = kind === 'dxt1' ? 8 : 16;
  const cols = Math.max(1, Math.ceil(width / 4));
  const rows = Math.max(1, Math.ceil(height / 4));
  let src = 0;
  const color = new Uint8Array(16);
  const alpha = new Uint8Array(16);
  for (let by = 0; by < rows; by++) {
    for (let bx = 0; bx < cols; bx++) {
      if (src + blockSize > data.length) break;
      let colorAt = 0;
      if (kind === 'dxt3') {
        for (let i = 0; i < 8; i++) {
          const byte = data[src + i];
          alpha[i * 2] = (byte & 15) * 17;
          alpha[i * 2 + 1] = (byte >>> 4) * 17;
        }
        colorAt = 8;
      } else if (kind === 'dxt5') {
        const a0 = data[src];
        const a1 = data[src + 1];
        let bits = 0;
        for (let i = 0; i < 6; i++) bits += data[src + 2 + i] * Math.pow(256, i);
        const palette = [a0, a1, 0, 0, 0, 0, 0, 0];
        if (a0 > a1) {
          for (let i = 1; i <= 6; i++) palette[i + 1] = ((7 - i) * a0 + i * a1) / 7;
        } else {
          for (let i = 1; i <= 4; i++) palette[i + 1] = ((5 - i) * a0 + i * a1) / 5;
          palette[6] = 0;
          palette[7] = 255;
        }
        for (let i = 0; i < 16; i++) alpha[i] = palette[Math.floor(bits / Math.pow(8, i)) & 7];
        colorAt = 8;
      }
      const c0 = data[src + colorAt] | (data[src + colorAt + 1] << 8);
      const c1 = data[src + colorAt + 2] | (data[src + colorAt + 3] << 8);
      const r0 = ((c0 >>> 11) & 31) * 255 / 31;
      const g0 = ((c0 >>> 5) & 63) * 255 / 63;
      const b0 = (c0 & 31) * 255 / 31;
      const r1 = ((c1 >>> 11) & 31) * 255 / 31;
      const g1 = ((c1 >>> 5) & 63) * 255 / 63;
      const b1 = (c1 & 31) * 255 / 31;
      color[0] = r0; color[1] = g0; color[2] = b0; color[3] = 255;
      color[4] = r1; color[5] = g1; color[6] = b1; color[7] = 255;
      const fourColor = kind !== 'dxt1' || c0 > c1;
      if (fourColor) {
        color[8] = (2 * r0 + r1) / 3; color[9] = (2 * g0 + g1) / 3; color[10] = (2 * b0 + b1) / 3; color[11] = 255;
        color[12] = (r0 + 2 * r1) / 3; color[13] = (g0 + 2 * g1) / 3; color[14] = (b0 + 2 * b1) / 3; color[15] = 255;
      } else {
        color[8] = (r0 + r1) / 2; color[9] = (g0 + g1) / 2; color[10] = (b0 + b1) / 2; color[11] = 255;
        color[12] = 0; color[13] = 0; color[14] = 0; color[15] = 0;
      }
      const bits = data[src + colorAt + 4] | (data[src + colorAt + 5] << 8) | (data[src + colorAt + 6] << 16) | (data[src + colorAt + 7] << 24);
      for (let py = 0; py < 4; py++) {
        const y = by * 4 + py;
        if (y >= height) break;
        for (let px = 0; px < 4; px++) {
          const x = bx * 4 + px;
          if (x >= width) continue;
          const at = (y * width + x) * 4;
          const code = (bits >>> ((py * 4 + px) * 2)) & 3;
          out[at] = color[code * 4];
          out[at + 1] = color[code * 4 + 1];
          out[at + 2] = color[code * 4 + 2];
          out[at + 3] = kind === 'dxt1' ? color[code * 4 + 3] : alpha[py * 4 + px];
        }
      }
      src += blockSize;
    }
  }
  return out;
}

/** Expand a mip to RGBA8 so the caller does not have to know every format. */
WWGL.mipToRgba = function mipToRgba(tex, mip) {
  const w = mip.width;
  const h = mip.height;
  const format = tex.format;
  if (format === 'rgba') {
    if (mip.data.length >= w * h * 4) return mip.data;
    throw new Error('RGBA mip is short');
  }
  if (format === 'dxt1' || format === 'dxt3' || format === 'dxt5') {
    return decodeDxt(mip.data, w, h, format);
  }
  const out = new Uint8Array(w * h * 4);
  if (format === 'r') {
    for (let i = 0; i < w * h; i++) {
      const value = mip.data[i] || 0;
      out[i * 4] = value; out[i * 4 + 1] = value; out[i * 4 + 2] = value; out[i * 4 + 3] = 255;
    }
    return out;
  }
  if (format === 'rg') {
    for (let i = 0; i < w * h; i++) {
      out[i * 4] = mip.data[i * 2] || 0;
      out[i * 4 + 1] = mip.data[i * 2 + 1] || 0;
      out[i * 4 + 2] = 0;
      out[i * 4 + 3] = 255;
    }
    return out;
  }
  throw new Error('cannot expand texture format ' + format);
};

WWGL.decodeDxt = decodeDxt;
WWGL.texFormat = TEX_FORMATS;