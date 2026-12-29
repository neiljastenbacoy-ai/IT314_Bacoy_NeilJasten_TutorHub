/**
 * TutorHub asset generator (pure Node, no native dependencies).
 *
 * Rebuilds every PNG in /assets from the TutorHub logo (scripts/logo.png):
 *   icon.png                     app icon (white background)
 *   splash-icon.png              transparent emblem for the splash screen
 *   android-icon-background.png  solid adaptive-icon background
 *   android-icon-foreground.png  adaptive-icon foreground (kept inside the safe zone)
 *   android-icon-monochrome.png  Android themed (single-colour) icon
 *   favicon.png                  web favicon
 *
 * Run: node scripts/generate-assets.js [path/to/logo.png]
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const SOURCE = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, 'logo.png');
const OUT_DIR = path.join(__dirname, '..', 'assets');

const WHITE = [255, 255, 255];
const BACKGROUND = WHITE; // app icon + adaptive icon background

// Fraction of the canvas height the logo artwork fills on each output.
const ICON_FILL = 0.88; // app icon: bold, fills most of the square
const SPLASH_FILL = 0.84; // splash emblem: a little breathing room
const ADAPTIVE_FILL = 0.56; // Android foreground: logo stays inside the 66dp adaptive-icon safe circle
const FAVICON_FILL = 0.9; // tiny canvas: use as many pixels as possible

// ---------------------------------------------------------------------------
// PNG decoder (8-bit RGB / RGBA, non-interlaced)
// ---------------------------------------------------------------------------
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(4) !== 0x0d0a1a0a) {
    throw new Error('Not a PNG file');
  }
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(
      `Unsupported PNG (bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace}). ` +
        'Use an 8-bit RGB or RGBA, non-interlaced PNG.',
    );
  }
  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++];
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const cur = raw[rp++];
      const a = x >= channels ? pixels[row + x - channels] : 0;
      const b = y > 0 ? pixels[row - stride + x] : 0;
      const c = x >= channels && y > 0 ? pixels[row - stride + x - channels] : 0;
      let v;
      switch (filter) {
        case 0: v = cur; break;
        case 1: v = cur + a; break;
        case 2: v = cur + b; break;
        case 3: v = cur + ((a + b) >> 1); break;
        case 4: v = cur + paeth(a, b, c); break;
        default: throw new Error(`Unknown PNG filter ${filter}`);
      }
      pixels[row + x] = v & 255;
    }
  }
  const rgba = Buffer.alloc(width * height * 4);
  if (channels === 4) {
    pixels.copy(rgba);
  } else {
    for (let i = 0, j = 0; i < width * height; i++) {
      rgba[j++] = pixels[i * 3];
      rgba[j++] = pixels[i * 3 + 1];
      rgba[j++] = pixels[i * 3 + 2];
      rgba[j++] = 255;
    }
  }
  return { width, height, data: rgba };
}

// ---------------------------------------------------------------------------
// PNG encoder (RGBA)
// ---------------------------------------------------------------------------
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Logo clean-up: drop faint background-removal residue, crop to the artwork
// ---------------------------------------------------------------------------
function cleanLogo(img) {
  const { width, height, data } = img;
  const alpha = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = data[i * 4 + 3];

  // Mark real artwork (>= 25% opacity) and everything within 2px of it.
  const strong = new Uint8Array(width * height);
  for (let i = 0; i < alpha.length; i++) strong[i] = alpha[i] >= 64 ? 1 : 0;
  const near = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!strong[y * width + x]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= width) continue;
          near[yy * width + xx] = 1;
        }
      }
    }
  }

  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let a = alpha[i];
      if (a > 0 && a <= 16 && !near[i]) a = 0; // faint residue far from the artwork
      if (a >= 250) a = 255; // snap the 254-alpha interior to fully opaque
      alpha[i] = a;
      if (a > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < minX) throw new Error('Logo is fully transparent');

  const cw = maxX - minX + 1;
  const ch = maxY - minY + 1;
  const out = Buffer.alloc(cw * ch * 4);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = (y + minY) * width + (x + minX);
      const a = alpha[si];
      if (a === 0) continue;
      const di = (y * cw + x) * 4;
      out[di] = data[si * 4];
      out[di + 1] = data[si * 4 + 1];
      out[di + 2] = data[si * 4 + 2];
      out[di + 3] = a;
    }
  }
  return { width: cw, height: ch, data: out };
}

// ---------------------------------------------------------------------------
// High-quality Lanczos-3 resampling in premultiplied-alpha space
// (resampling straight RGBA would bleed the colour of transparent pixels in)
// ---------------------------------------------------------------------------
function lanczos3(x) {
  if (x === 0) return 1;
  if (x <= -3 || x >= 3) return 0;
  const px = Math.PI * x;
  return (3 * Math.sin(px) * Math.sin(px / 3)) / (px * px);
}

function resampleTaps(srcLen, dstLen) {
  const scale = srcLen / dstLen;
  const stretch = Math.max(1, scale);
  const support = 3 * stretch;
  const taps = [];
  for (let d = 0; d < dstLen; d++) {
    const center = (d + 0.5) * scale - 0.5;
    const left = Math.ceil(center - support);
    const right = Math.floor(center + support);
    const list = [];
    let sum = 0;
    for (let s = left; s <= right; s++) {
      const w = lanczos3((s - center) / stretch);
      if (w === 0) continue;
      list.push([Math.min(srcLen - 1, Math.max(0, s)), w]);
      sum += w;
    }
    for (const t of list) t[1] /= sum;
    taps.push(list);
  }
  return taps;
}

function resizePremultiplied(img, dw, dh) {
  const { width: sw, height: sh, data } = img;

  // Horizontal pass: sw x sh -> dw x sh (float premultiplied RGBA, 0..255)
  const tapsX = resampleTaps(sw, dw);
  const tmp = new Float64Array(dw * sh * 4);
  for (let y = 0; y < sh; y++) {
    for (let dx = 0; dx < dw; dx++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const [sx, w] of tapsX[dx]) {
        const si = (y * sw + sx) * 4;
        const pa = (data[si + 3] / 255) * w;
        r += data[si] * pa;
        g += data[si + 1] * pa;
        b += data[si + 2] * pa;
        a += data[si + 3] * w;
      }
      const ca = Math.min(255, Math.max(0, a));
      const ti = (y * dw + dx) * 4;
      tmp[ti] = Math.min(ca, Math.max(0, r));
      tmp[ti + 1] = Math.min(ca, Math.max(0, g));
      tmp[ti + 2] = Math.min(ca, Math.max(0, b));
      tmp[ti + 3] = ca;
    }
  }

  // Vertical pass: dw x sh -> dw x dh, back to straight RGBA bytes
  const tapsY = resampleTaps(sh, dh);
  const out = Buffer.alloc(dw * dh * 4);
  for (let dy = 0; dy < dh; dy++) {
    for (let x = 0; x < dw; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (const [sy, w] of tapsY[dy]) {
        const si = (sy * dw + x) * 4;
        r += tmp[si] * w;
        g += tmp[si + 1] * w;
        b += tmp[si + 2] * w;
        a += tmp[si + 3] * w;
      }
      const ca = Math.min(255, Math.max(0, a));
      if (ca <= 0) continue;
      const cr = Math.min(ca, Math.max(0, r));
      const cg = Math.min(ca, Math.max(0, g));
      const cb = Math.min(ca, Math.max(0, b));
      const di = (dy * dw + x) * 4;
      out[di] = Math.round(Math.min(255, (cr * 255) / ca));
      out[di + 1] = Math.round(Math.min(255, (cg * 255) / ca));
      out[di + 2] = Math.round(Math.min(255, (cb * 255) / ca));
      out[di + 3] = Math.round(ca);
    }
  }
  return { width: dw, height: dh, data: out };
}

// ---------------------------------------------------------------------------
// Compose the logo onto a square canvas
// ---------------------------------------------------------------------------
function render(logo, size, { fill, background = null, monochrome = false }) {
  const targetH = Math.round(size * fill);
  const targetW = Math.max(1, Math.round(logo.width * (targetH / logo.height)));
  const scaled = resizePremultiplied(logo, targetW, targetH);
  const out = Buffer.alloc(size * size * 4);

  if (background) {
    for (let i = 0; i < size * size; i++) {
      out[i * 4] = background[0];
      out[i * 4 + 1] = background[1];
      out[i * 4 + 2] = background[2];
      out[i * 4 + 3] = 255;
    }
  }

  const ox = Math.round((size - targetW) / 2);
  const oy = Math.round((size - targetH) / 2);
  for (let y = 0; y < targetH; y++) {
    for (let x = 0; x < targetW; x++) {
      const si = (y * targetW + x) * 4;
      const a = scaled.data[si + 3];
      if (a === 0) continue;
      let r = scaled.data[si], g = scaled.data[si + 1], b = scaled.data[si + 2];
      if (monochrome) r = g = b = 255;
      const di = ((oy + y) * size + (ox + x)) * 4;
      if (background) {
        const ia = 255 - a;
        out[di] = Math.round((r * a + background[0] * ia) / 255);
        out[di + 1] = Math.round((g * a + background[1] * ia) / 255);
        out[di + 2] = Math.round((b * a + background[2] * ia) / 255);
        out[di + 3] = 255;
      } else {
        out[di] = r;
        out[di + 1] = g;
        out[di + 2] = b;
        out[di + 3] = a;
      }
    }
  }
  return out;
}

function solid(size, color) {
  const out = Buffer.alloc(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    out[i * 4] = color[0];
    out[i * 4 + 1] = color[1];
    out[i * 4 + 2] = color[2];
    out[i * 4 + 3] = 255;
  }
  return out;
}

function write(name, size, rgba) {
  const file = path.join(OUT_DIR, name);
  fs.writeFileSync(file, encodePNG(size, size, rgba));
  console.log(`wrote ${name} (${size}x${size}, ${fs.statSync(file).size} bytes)`);
}

// ---------------------------------------------------------------------------
// Build each asset
// ---------------------------------------------------------------------------
const logo = cleanLogo(decodePNG(fs.readFileSync(SOURCE)));
console.log(`logo: ${logo.width}x${logo.height} content from ${path.relative(process.cwd(), SOURCE)}`);

fs.mkdirSync(OUT_DIR, { recursive: true });

// 1. Main app icon: white background, logo filling most of the canvas.
write('icon.png', 1024, render(logo, 1024, { fill: ICON_FILL, background: BACKGROUND }));
// 2. Splash emblem: transparent so it sits on the (white) splash background.
write('splash-icon.png', 1024, render(logo, 1024, { fill: SPLASH_FILL }));
// 3. Android adaptive icon: solid background layer + foreground inside the safe zone.
write('android-icon-background.png', 512, solid(512, BACKGROUND));
write('android-icon-foreground.png', 512, render(logo, 512, { fill: ADAPTIVE_FILL }));
// 4. Android themed (monochrome) icon: white silhouette, same placement as the foreground.
write('android-icon-monochrome.png', 512, render(logo, 512, { fill: ADAPTIVE_FILL, monochrome: true }));
// 5. Web favicon: same look as the app icon, tuned for 48px.
write('favicon.png', 48, render(logo, 48, { fill: FAVICON_FILL, background: BACKGROUND }));
