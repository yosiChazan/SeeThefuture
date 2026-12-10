// Reading a visitor's passport from a phone photo (decision 273), in the browser: the photo never
// leaves the computer. A whole page read as free text is noise, so only the machine-readable
// zone is looked for: the photo is shrunk, made black and white against its own lighting, and
// read with the MRZ letters alone (A-Z, 0-9, <), first as it is, then its lower part, then turned
// a quarter each way and upside down, until two lines pass their check digits (mrz.ts).
// The image steps are pure functions over a grey picture, so they run in tests too.

import { parseMrz, type Mrz } from './mrz.ts';

export interface Gray { w: number; h: number; data: Uint8Array }

export function toGray(rgba: Uint8ClampedArray | Uint8Array, w: number, h: number): Gray {
  const data = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) data[i] = (rgba[i * 4] * 299 + rgba[i * 4 + 1] * 587 + rgba[i * 4 + 2] * 114) / 1000;
  return { w, h, data };
}

// Shrunk (never enlarged) so its longer side is at most max, by averaging boxes.
export function shrink(g: Gray, max: number): Gray {
  const f = Math.max(g.w, g.h) / max;
  if (f <= 1) return g;
  const w = Math.round(g.w / f), h = Math.round(g.h / f), data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * f), y1 = Math.min(g.h, Math.floor((y + 1) * f));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * f), x1 = Math.min(g.w, Math.floor((x + 1) * f));
      let s = 0, n = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) { s += g.data[yy * g.w + xx]; n++; }
      data[y * w + x] = n ? s / n : 255;
    }
  }
  return { w, h, data };
}

// A quarter turn clockwise, times q.
export function rotate(g: Gray, q: number): Gray {
  q = ((q % 4) + 4) % 4;
  if (q === 0) return g;
  const w = q % 2 ? g.h : g.w, h = q % 2 ? g.w : g.h, data = new Uint8Array(w * h);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    const [nx, ny] = q === 1 ? [g.h - 1 - y, x] : q === 2 ? [g.w - 1 - x, g.h - 1 - y] : [y, g.w - 1 - x];
    data[ny * w + nx] = g.data[y * g.w + x];
  }
  return { w, h, data };
}

// The angle (degrees) that makes the text rows straightest: black pixels projected on the rows
// at each angle; straight lines of text give the most uneven profile.
export function skewAngle(g: Gray, max = 12, step = 0.5): number {
  const b = binarize(shrink(g, 800));
  const pts: number[] = [];
  for (let y = 0; y < b.h; y++) for (let x = 0; x < b.w; x++) if (!b.data[y * b.w + x]) pts.push(x, y);
  let best = 0, bestScore = -1;
  for (let a = -max; a <= max; a += step) {
    const sin = Math.sin((a * Math.PI) / 180), cos = Math.cos((a * Math.PI) / 180), off = b.w;
    const rows = new Float64Array(b.h + 2 * b.w);
    for (let i = 0; i < pts.length; i += 2) rows[Math.round(pts[i + 1] * cos - pts[i] * sin) + off]++;
    let score = 0;
    for (const r of rows) score += r * r;
    if (score > bestScore) { bestScore = score; best = a; }
  }
  return best;
}

// Turned by a small angle (degrees, the same sense as skewAngle), the corners filled white.
export function straighten(g: Gray, angle: number): Gray {
  if (!angle) return g;
  const sin = Math.sin((angle * Math.PI) / 180), cos = Math.cos((angle * Math.PI) / 180);
  const cx = g.w / 2, cy = g.h / 2, data = new Uint8Array(g.w * g.h).fill(255);
  for (let y = 0; y < g.h; y++) for (let x = 0; x < g.w; x++) {
    // Where this output pixel comes from in the slanted picture.
    const sx = Math.round(cx + (x - cx) * cos - (y - cy) * sin), sy = Math.round(cy + (x - cx) * sin + (y - cy) * cos);
    if (sx >= 0 && sx < g.w && sy >= 0 && sy < g.h) data[y * g.w + x] = g.data[sy * g.w + sx];
  }
  return { w: g.w, h: g.h, data };
}

// The rows from a fraction of the height down to the bottom.
export function lower(g: Gray, from: number): Gray {
  const y0 = Math.floor(g.h * from);
  return { w: g.w, h: g.h - y0, data: g.data.slice(y0 * g.w) };
}

// Black where a pixel is clearly darker than its neighbourhood (an uneven phone light is fine).
export function binarize(g: Gray, radius = Math.max(8, Math.round(Math.max(g.w, g.h) / 60)), k = 0.12, minDiff = 28): Gray {
  const { w, h } = g, I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) { row += g.data[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  }
  const data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const ya = Math.max(0, y - radius), yb = Math.min(h, y + radius + 1);
    for (let x = 0; x < w; x++) {
      const xa = Math.max(0, x - radius), xb = Math.min(w, x + radius + 1);
      const mean = (I[yb * (w + 1) + xb] - I[ya * (w + 1) + xb] - I[yb * (w + 1) + xa] + I[ya * (w + 1) + xa]) / ((yb - ya) * (xb - xa));
      // A little smoothing of the pixel itself, and a least difference, keep the grain of a
      // phone photo (and the patterned background of the page) from turning into speckles.
      let p = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const yy = y + dy, xx = x + dx;
        if (yy >= 0 && yy < h && xx >= 0 && xx < w) { p += g.data[yy * w + xx]; n++; }
      }
      data[y * w + x] = p / n < mean - Math.max(mean * k, minDiff) ? 0 : 255;
    }
  }
  return { w, h, data };
}

// The rows from y0 to y1 and the columns from x0 to x1, kept inside the picture.
export function crop(g: Gray, x0: number, y0: number, x1: number, y1: number): Gray {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(g.w, Math.ceil(x1)); y1 = Math.min(g.h, Math.ceil(y1));
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0), data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) data.set(g.data.subarray((y0 + y) * g.w + x0, (y0 + y) * g.w + x0 + w), y * w);
  return { w, h, data };
}

// Enlarged or shrunk by a factor, smoothly (bilinear).
export function scale(g: Gray, f: number): Gray {
  const w = Math.max(1, Math.round(g.w * f)), h = Math.max(1, Math.round(g.h * f)), data = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(g.h - 1, Math.max(0, (y + 0.5) / f - 0.5)), y0 = Math.floor(sy), y1 = Math.min(g.h - 1, y0 + 1), fy = sy - y0;
    for (let x = 0; x < w; x++) {
      const sx = Math.min(g.w - 1, Math.max(0, (x + 0.5) / f - 0.5)), x0 = Math.floor(sx), x1 = Math.min(g.w - 1, x0 + 1), fx = sx - x0;
      const top = g.data[y0 * g.w + x0] * (1 - fx) + g.data[y0 * g.w + x1] * fx, bottom = g.data[y1 * g.w + x0] * (1 - fx) + g.data[y1 * g.w + x1] * fx;
      data[y * w + x] = top * (1 - fy) + bottom * fy;
    }
  }
  return { w, h, data };
}

// Contrast stretched so the darkest hundredth is black and the lightest is white.
export function stretch(g: Gray): Gray {
  const hist = new Array(256).fill(0);
  for (const v of g.data) hist[v]++;
  const cut = g.data.length / 100;
  let lo = 0, hi = 255, acc = 0;
  while (lo < 255 && (acc += hist[lo]) < cut) lo++;
  acc = 0;
  while (hi > 0 && (acc += hist[hi]) < cut) hi--;
  if (hi <= lo) return g;
  return { w: g.w, h: g.h, data: g.data.map((v) => Math.max(0, Math.min(255, ((v - lo) * 255) / (hi - lo)))) };
}

export interface OcrLine { text: string; x0: number; y0: number; x1: number; y1: number }
export type Recognize = (g: Gray) => Promise<{ text: string; lines: OcrLine[] }>;

// Where the MRZ seems to be in a reading: the lowest line full of fillers ('<'), with the line
// above it when that one is close.
export function mrzBox(lines: OcrLine[]): Omit<OcrLine, 'text'> | null {
  const filled = lines.filter((l) => (l.text.match(/</g) ?? []).length >= 4 && l.x1 - l.x0 > 4 * (l.y1 - l.y0));
  if (!filled.length) return null;
  const last = filled.reduce((a, b) => (b.y0 > a.y0 ? b : a));
  const h = last.y1 - last.y0;
  const above = lines.filter((l) => l !== last && l.y1 <= last.y0 + h / 2 && last.y0 - l.y1 < 2.5 * h && l.x1 - l.x0 > 4 * h)
    .reduce<OcrLine | null>((a, b) => (!a || b.y0 > a.y0 ? b : a), null);
  const box = above ? { x0: Math.min(last.x0, above.x0), y0: above.y0, x1: Math.max(last.x1, above.x1), y1: last.y1 } : { x0: last.x0, y0: last.y0 - 2 * h, x1: last.x1, y1: last.y1 };
  return box;
}

// The tries, cheapest and likeliest first: upright, then its lower part, then turned.
const TRIES: { turn: number; from: number }[] = [
  { turn: 0, from: 0 }, { turn: 0, from: 0.45 }, { turn: 1, from: 0 }, { turn: 3, from: 0 }, { turn: 2, from: 0 },
  { turn: 1, from: 0.45 }, { turn: 3, from: 0.45 }, { turn: 2, from: 0.45 },
];

// The MRZ of a photo, or the best unconfirmed reading, or null. Each try reads the picture
// (turned, straightened); where it sees lines of fillers, that band is cut from a sharper copy,
// enlarged and read again: on a phone photo the MRZ is small, and read alone it comes out clean.
export async function readMrz(photo: Gray, recognize: Recognize, onTry?: (i: number, of: number) => void): Promise<Mrz | null> {
  const base = shrink(photo, 2200), sharp = shrink(photo, 4400), ratio = sharp.w / base.w;
  let fallback: Mrz | null = null, zoomedFallback: Mrz | null = null;
  const turned = new Map<number, { img: Gray; angle: number; sharp?: Gray }>();
  for (const [i, t] of TRIES.entries()) {
    onTry?.(i + 1, TRIES.length);
    if (!turned.has(t.turn)) { const r = rotate(base, t.turn), angle = skewAngle(r); turned.set(t.turn, { img: straighten(r, angle), angle }); }
    const tt = turned.get(t.turn)!, top = Math.floor(tt.img.h * t.from);
    const res = await recognize(binarize(lower(tt.img, t.from)));
    const m = parseMrz(res.text);
    if (m?.checked) return m;
    fallback ??= m;
    const box = mrzBox(res.lines);
    if (!box) continue;
    tt.sharp ??= straighten(rotate(sharp, t.turn), tt.angle);
    const h = box.y1 - box.y0, mx = 0.04 * tt.img.w;
    const band = crop(tt.sharp, (box.x0 - mx) * ratio, (box.y0 + top - h * 0.4) * ratio, (box.x1 + mx) * ratio, (box.y1 + top + h * 0.4) * ratio);
    // About 50 pixels a line of letters, as tesseract likes it.
    const zoomed0 = scale(band, Math.min(4, Math.max(0.5, 50 / (h * ratio / 2.4))));
    // A photo taken at a slant leaves the band a little skewed of its own: straightened again.
    const zoomed = straighten(zoomed0, skewAngle(zoomed0, 6, 0.25));
    // Read as grey first (tesseract's own threshold likes a soft photo), then black and white.
    for (const img of [stretch(zoomed), binarize(zoomed, Math.max(10, Math.round(zoomed.h / 6)))]) {
      const z = parseMrz((await recognize(img)).text);
      if (z?.checked) return z;
      zoomedFallback ??= z;
    }
  }
  return zoomedFallback ?? fallback;
}

// The browser side: a picture file to grey, and tesseract with the MRZ letters only.
export async function fileToGray(file: Blob): Promise<Gray> {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas');
  c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0);
  return toGray(ctx.getImageData(0, 0, c.width, c.height).data, c.width, c.height);
}

function grayToCanvas(g: Gray): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = g.w; c.height = g.h;
  const ctx = c.getContext('2d')!, img = ctx.createImageData(g.w, g.h);
  for (let i = 0; i < g.w * g.h; i++) { img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = g.data[i]; img.data[i * 4 + 3] = 255; }
  ctx.putImageData(img, 0, 0);
  return c;
}

export const MRZ_PARAMS = { tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789<', tessedit_pageseg_mode: '6' } as const;

export async function readPassportPhoto(file: Blob, onTry?: (i: number, of: number) => void): Promise<Mrz | null> {
  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng');
  try {
    await worker.setParameters(MRZ_PARAMS as never);
    const photo = await fileToGray(file);
    return await readMrz(photo, async (g) => {
      const { data } = await worker.recognize(grayToCanvas(g), {}, { text: true, blocks: true });
      const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines.map((l) => ({ text: l.text, ...l.bbox }))));
      return { text: data.text, lines };
    }, onTry);
  } finally { await worker.terminate(); }
}
