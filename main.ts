// One Egg, One Legendary Breakfast — make.fun program/v1 entry.
//
// Renders a single 1024x1024 PNG of a legendary one-egg breakfast:
// a sunny-side-up egg fried in a hole cut in sourdough toast, with
// roasted cherry tomatoes, crispy potato wedges, butter, chives and
// steam, on a ceramic plate on a warm wooden table. Everything is
// drawn procedurally with a small software rasterizer and encoded as
// PNG with node:zlib — no network, no randomness without a fixed
// seed, no timestamps. The output is byte-identical on every run.
//
// Output: /output/entry.png (override with OUTPUT_PATH for local runs).

import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";

const W = 1024;
const H = 1024;

// ---------------------------------------------------------------------------
// Deterministic PRNG (mulberry32, fixed seed) — the only source of noise.
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(20261205);

// ---------------------------------------------------------------------------
// Colour helpers
// ---------------------------------------------------------------------------
type RGB = [number, number, number];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function mix(c1: RGB, c2: RGB, t: number): RGB {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

// Radial gradient between stops: stops are [position 0..1, colour].
function radial(stops: Array<[number, RGB]>): (d: number) => RGB {
  return (d: number) => {
    if (d <= stops[0][0]) return stops[0][1];
    for (let i = 1; i < stops.length; i++) {
      if (d <= stops[i][0]) {
        const t = (d - stops[i - 1][0]) / (stops[i][0] - stops[i - 1][0]);
        return mix(stops[i - 1][1], stops[i][1], t);
      }
    }
    return stops[stops.length - 1][1];
  };
}

// ---------------------------------------------------------------------------
// Canvas: float RGBA buffer (r,g,b 0..255, a 0..1), source-over compositing.
// ---------------------------------------------------------------------------
type ColorAt = (x: number, y: number, d: number) => [number, number, number, number];

class Canvas {
  readonly w: number;
  readonly h: number;
  readonly data: Float32Array; // w*h*4

  constructor(w: number, h: number) {
    this.w = w;
    this.h = h;
    this.data = new Float32Array(w * h * 4);
  }

  blend(x: number, y: number, r: number, g: number, b: number, a: number): void {
    const xi = x | 0;
    const yi = y | 0;
    if (xi < 0 || yi < 0 || xi >= this.w || yi >= this.h || a <= 0) return;
    const i = (yi * this.w + xi) * 4;
    const da = this.data[i + 3];
    const oa = a + da * (1 - a);
    if (oa <= 0) return;
    this.data[i] = (r * a + this.data[i] * da * (1 - a)) / oa;
    this.data[i + 1] = (g * a + this.data[i + 1] * da * (1 - a)) / oa;
    this.data[i + 2] = (b * a + this.data[i + 2] * da * (1 - a)) / oa;
    this.data[i + 3] = oa;
  }

  // Solid fill of a disc, or gradient fill via colorAt(x, y, d01).
  disc(cx: number, cy: number, r: number, colorAt: ColorAt): void {
    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const d = Math.sqrt(dx * dx + dy * dy) / r;
        if (d > 1) continue;
        const c = colorAt(x, y, d);
        this.blend(x, y, c[0], c[1], c[2], c[3]);
      }
    }
  }

  solidDisc(cx: number, cy: number, r: number, c: RGB, a: number): void {
    this.disc(cx, cy, r, () => [c[0], c[1], c[2], a]);
  }

  ellipse(cx: number, cy: number, rx: number, ry: number, colorAt: ColorAt): void {
    const x0 = Math.max(0, Math.floor(cx - rx));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + rx));
    const y0 = Math.max(0, Math.floor(cy - ry));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + ry));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - cx) / rx;
        const dy = (y - cy) / ry;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d > 1) continue;
        const c = colorAt(x, y, d);
        this.blend(x, y, c[0], c[1], c[2], c[3]);
      }
    }
  }

  solidEllipse(cx: number, cy: number, rx: number, ry: number, c: RGB, a: number): void {
    this.ellipse(cx, cy, rx, ry, () => [c[0], c[1], c[2], a]);
  }

  // Organic disc: radius modulated by a sine wobble — for egg white, toast.
  wobblyDisc(
    cx: number, cy: number, r: number,
    amp: number, freq: number, phase: number,
    colorAt: ColorAt,
  ): void {
    const x0 = Math.max(0, Math.floor(cx - r - amp));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r + amp));
    const y0 = Math.max(0, Math.floor(cy - r - amp));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r + amp));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const ang = Math.atan2(dy, dx);
        const rr = r * (1 + amp * Math.sin(freq * ang + phase) / r);
        const dist = Math.sqrt(dx * dx + dy * dy);
        if (dist > rr) continue;
        const c = colorAt(x, y, dist / r);
        this.blend(x, y, c[0], c[1], c[2], c[3]);
      }
    }
  }

  // Ring stroke: disc outline of given thickness.
  ring(cx: number, cy: number, r: number, width: number, c: RGB, a: number): void {
    const x0 = Math.max(0, Math.floor(cx - r - width));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r + width));
    const y0 = Math.max(0, Math.floor(cy - r - width));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r + width));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.abs(Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) - r);
        if (d > width / 2) continue;
        const edge = 1 - Math.max(0, d - width / 2 + 1);
        this.blend(x, y, c[0], c[1], c[2], a * Math.max(0, Math.min(1, edge)));
      }
    }
  }

  // Arc stroke (partial ring), angles in radians.
  arc(cx: number, cy: number, r: number, width: number, a0: number, a1: number, c: RGB, a: number): void {
    const x0 = Math.max(0, Math.floor(cx - r - width));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + r + width));
    const y0 = Math.max(0, Math.floor(cy - r - width));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + r + width));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const ang = Math.atan2(y - cy, x - cx);
        let t = ang - a0;
        while (t < 0) t += Math.PI * 2;
        while (t >= Math.PI * 2) t -= Math.PI * 2;
        const span = ((a1 - a0) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2);
        if (t > span) continue;
        const d = Math.abs(Math.sqrt((x - cx) ** 2 + (y - cy) ** 2) - r);
        if (d > width / 2) continue;
        this.blend(x, y, c[0], c[1], c[2], a);
      }
    }
  }

  // Filled polygon (scanline), colour from colorAt(x, y, 0).
  polygon(pts: Array<[number, number]>, colorAt: ColorAt): void {
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      minY = Math.min(minY, p[1]);
      maxY = Math.max(maxY, p[1]);
    }
    minY = Math.max(0, Math.floor(minY));
    maxY = Math.min(this.h - 1, Math.ceil(maxY));
    for (let y = minY; y <= maxY; y++) {
      const xs: number[] = [];
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i];
        const [x1, y1] = pts[(i + 1) % pts.length];
        if ((y0 <= y && y1 > y) || (y1 <= y && y0 > y)) {
          xs.push(x0 + ((y - y0) / (y1 - y0)) * (x1 - x0));
        }
      }
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const xa = Math.max(0, Math.ceil(xs[k]));
        const xb = Math.min(this.w - 1, Math.floor(xs[k + 1]));
        for (let x = xa; x <= xb; x++) {
          const c = colorAt(x, y, 0);
          this.blend(x, y, c[0], c[1], c[2], c[3]);
        }
      }
    }
  }

  solidPolygon(pts: Array<[number, number]>, c: RGB, a: number): void {
    this.polygon(pts, () => [c[0], c[1], c[2], a]);
  }

  fillRect(x: number, y: number, w: number, h: number, c: RGB, a: number): void {
    const x0 = Math.max(0, Math.floor(x));
    const x1 = Math.min(this.w - 1, Math.ceil(x + w));
    const y0 = Math.max(0, Math.floor(y));
    const y1 = Math.min(this.h - 1, Math.ceil(y + h));
    for (let yy = y0; yy <= y1; yy++) {
      for (let xx = x0; xx <= x1; xx++) {
        this.blend(xx, yy, c[0], c[1], c[2], a);
      }
    }
  }

  // Rotated rectangle (filled), rotation in radians.
  rotRect(cx: number, cy: number, w: number, h: number, rot: number, c: RGB, a: number): void {
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const hw = w / 2;
    const hh = h / 2;
    const x0 = Math.max(0, Math.floor(cx - hw - hh));
    const x1 = Math.min(this.w - 1, Math.ceil(cx + hw + hh));
    const y0 = Math.max(0, Math.floor(cy - hw - hh));
    const y1 = Math.min(this.h - 1, Math.ceil(cy + hw + hh));
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const dy = y - cy;
        const lx = dx * cos + dy * sin;
        const ly = -dx * sin + dy * cos;
        if (Math.abs(lx) > hw || Math.abs(ly) > hh) continue;
        this.blend(x, y, c[0], c[1], c[2], a);
      }
    }
  }

  // Thick line drawn as a chain of discs.
  thickLine(x0: number, y0: number, x1: number, y1: number, width: number, c: RGB, a: number): void {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(len / (width / 3)));
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      this.solidDisc(lerp(x0, x1, t), lerp(y0, y1, t), width / 2, c, a);
    }
  }

  // Wavy thick line (for steam): x wobbles with sin along the way.
  wavyLine(x0: number, y0: number, x1: number, y1: number, width: number, wobble: number, freq: number, phase: number, c: RGB, a: number): void {
    const len = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(len / 2));
    const nx = -(y1 - y0) / len;
    const ny = (x1 - x0) / len;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const off = wobble * Math.sin(freq * t * Math.PI * 2 + phase) * (1 - t * 0.4);
      this.solidDisc(lerp(x0, x1, t) + nx * off, lerp(y0, y1, t) + ny * off, width / 2, c, a);
    }
  }

  // Random speckles inside a disc.
  speckle(cx: number, cy: number, r: number, n: number, size: number, colors: RGB[], alphas: number[]): void {
    for (let i = 0; i < n; i++) {
      const ang = rng() * Math.PI * 2;
      const rr = Math.sqrt(rng()) * r;
      const x = cx + Math.cos(ang) * rr;
      const y = cy + Math.sin(ang) * rr;
      const ci = Math.floor(rng() * colors.length);
      this.solidDisc(x, y, size * (0.5 + rng()), colors[ci], alphas[ci]);
    }
  }

  // Separable box blur, in place (radius in px).
  blur(radius: number): void {
    if (radius < 1) return;
    const tmp = new Float32Array(this.data.length);
    const w = this.w;
    const h = this.h;
    const k = radius * 2 + 1;
    // Horizontal pass.
    for (let y = 0; y < h; y++) {
      let acc = [0, 0, 0, 0];
      for (let dx = -radius; dx <= radius; dx++) {
        const xx = Math.min(w - 1, Math.max(0, dx));
        const i = (y * w + xx) * 4;
        acc[0] += this.data[i];
        acc[1] += this.data[i + 1];
        acc[2] += this.data[i + 2];
        acc[3] += this.data[i + 3];
      }
      for (let x = 0; x < w; x++) {
        const o = (y * w + x) * 4;
        tmp[o] = acc[0] / k;
        tmp[o + 1] = acc[1] / k;
        tmp[o + 2] = acc[2] / k;
        tmp[o + 3] = acc[3] / k;
        const xa = Math.min(w - 1, Math.max(0, x - radius));
        const xb = Math.min(w - 1, Math.max(0, x + radius + 1));
        const ia = (y * w + xa) * 4;
        const ib = (y * w + xb) * 4;
        acc[0] += this.data[ib] - this.data[ia];
        acc[1] += this.data[ib + 1] - this.data[ia + 1];
        acc[2] += this.data[ib + 2] - this.data[ia + 2];
        acc[3] += this.data[ib + 3] - this.data[ia + 3];
      }
    }
    // Vertical pass.
    const out = new Float32Array(this.data.length);
    for (let x = 0; x < w; x++) {
      let acc = [0, 0, 0, 0];
      for (let dy = -radius; dy <= radius; dy++) {
        const yy = Math.min(h - 1, Math.max(0, dy));
        const i = (yy * w + x) * 4;
        acc[0] += tmp[i];
        acc[1] += tmp[i + 1];
        acc[2] += tmp[i + 2];
        acc[3] += tmp[i + 3];
      }
      for (let y = 0; y < h; y++) {
        const o = (y * w + x) * 4;
        out[o] = acc[0] / k;
        out[o + 1] = acc[1] / k;
        out[o + 2] = acc[2] / k;
        out[o + 3] = acc[3] / k;
        const ya = Math.min(h - 1, Math.max(0, y - radius));
        const yb = Math.min(h - 1, Math.max(0, y + radius + 1));
        const ia = (ya * w + x) * 4;
        const ib = (yb * w + x) * 4;
        acc[0] += tmp[ib] - tmp[ia];
        acc[1] += tmp[ib + 1] - tmp[ia + 1];
        acc[2] += tmp[ib + 2] - tmp[ia + 2];
        acc[3] += tmp[ib + 3] - tmp[ia + 3];
      }
    }
    this.data.set(out);
  }

  // Composite this layer over dst (this layer's alpha is honoured).
  compositeOver(dst: Canvas): void {
    for (let i = 0; i < this.data.length; i += 4) {
      const a = this.data[i + 3];
      if (a <= 0) continue;
      const x = (i / 4) % this.w;
      const y = Math.floor(i / 4 / this.w);
      dst.blend(x, y, this.data[i], this.data[i + 1], this.data[i + 2], a);
    }
  }
}

// ---------------------------------------------------------------------------
// 5x7 bitmap font (uppercase + digits + punctuation used by the caption).
// ---------------------------------------------------------------------------
const FONT: Record<string, string[]> = {
  A: ["01110", "10001", "10001", "11111", "10001", "10001", "10001"],
  B: ["11110", "10001", "10001", "11110", "10001", "10001", "11110"],
  D: ["11110", "10001", "10001", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "10000", "11110", "10000", "10000", "11111"],
  F: ["11111", "10000", "10000", "11110", "10000", "10000", "10000"],
  G: ["01110", "10001", "10000", "10111", "10001", "10001", "01111"],
  K: ["10001", "10010", "10100", "11000", "10100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "10000", "10000", "11111"],
  N: ["10001", "11001", "10101", "10011", "10001", "10001", "10001"],
  O: ["01110", "10001", "10001", "10001", "10001", "10001", "01110"],
  R: ["11110", "10001", "10001", "11110", "10100", "10010", "10001"],
  S: ["01111", "10000", "10000", "01110", "00001", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100", "00100", "00100"],
  Y: ["10001", "10001", "01010", "00100", "00100", "00100", "00100"],
  ".": ["00000", "00000", "00000", "00000", "00000", "01100", "01100"],
  "·": ["00000", "00000", "01100", "01100", "00000", "00000", "00000"],
  " ": ["00000", "00000", "00000", "00000", "00000", "00000", "00000"],
};

function drawText(cv: Canvas, text: string, cx: number, y: number, scale: number, c: RGB, a: number): void {
  const advance = 6 * scale;
  const totalW = text.length * advance - scale;
  let x = Math.round(cx - totalW / 2);
  for (const ch of text) {
    const glyph = FONT[ch] ?? FONT[" "];
    for (let row = 0; row < 7; row++) {
      for (let col = 0; col < 5; col++) {
        if (glyph[row][col] === "1") {
          cv.fillRect(x + col * scale, y + row * scale, scale, scale, c, a);
        }
      }
    }
    x += advance;
  }
}

// ---------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------
const PLATE_X = 512;
const PLATE_Y = 462;
const PLATE_R = 332;

function drawTable(cv: Canvas): void {
  // Warm wooden table: planks with grain.
  cv.fillRect(0, 0, W, H, [143, 92, 48], 1);
  const plankH = 128;
  for (let p = 0; p < Math.ceil(H / plankH); p++) {
    const y0 = p * plankH;
    const tint = p % 2 === 0 ? [150, 98, 52] as RGB : [136, 86, 44] as RGB;
    cv.fillRect(0, y0, W, plankH, tint, 0.55);
    // Grain: wavy horizontal lines inside the plank.
    for (let g = 0; g < 12; g++) {
      const gy = y0 + 8 + rng() * (plankH - 16);
      const dark: RGB = [96, 58, 26];
      const alpha = 0.05 + rng() * 0.09;
      const amp = 2 + rng() * 5;
      const phase = rng() * Math.PI * 2;
      const freq = 1 + rng() * 2;
      const steps = 64;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const x = t * W;
        const yy = gy + amp * Math.sin(freq * Math.PI * 2 * t + phase);
        cv.solidDisc(x, yy, 1.6, dark, alpha);
      }
    }
    // Plank separator.
    cv.fillRect(0, y0 + plankH - 2, W, 2, [70, 42, 18], 0.55);
    // A knot here and there.
    if (rng() < 0.7) {
      const kx = 60 + rng() * (W - 120);
      const ky = y0 + 20 + rng() * (plankH - 40);
      cv.ellipse(kx, ky, 14 + rng() * 10, 7 + rng() * 4, () => [88, 52, 22, 0.28]);
      cv.ellipse(kx, ky, 6, 3, () => [70, 40, 16, 0.35]);
    }
  }
  // Warm morning light from the top-left.
  cv.disc(260, 120, 900, (_x, _y, d) => [255, 226, 170, 0.10 * (1 - d)]);
}

function drawPlateShadow(layer: Canvas): void {
  layer.solidEllipse(PLATE_X + 18, PLATE_Y + 26, PLATE_R + 12, PLATE_R + 6, [30, 16, 6], 0.42);
  layer.solidEllipse(PLATE_X + 10, PLATE_Y + 16, PLATE_R - 20, PLATE_R - 26, [30, 16, 6], 0.25);
}

function drawPlate(cv: Canvas): void {
  const grad = radial([
    [0, [255, 252, 245]],
    [0.72, [250, 246, 236]],
    [0.9, [238, 229, 211]],
    [1, [226, 214, 192]],
  ]);
  cv.disc(PLATE_X, PLATE_Y, PLATE_R, (_x, _y, d) => {
    const c = grad(d);
    return [c[0], c[1], c[2], 1];
  });
  // Inner well shading.
  cv.disc(PLATE_X, PLATE_Y, 262, (_x, _y, d) => [232, 222, 200, 0.35 * d]);
  // Rim ring.
  cv.ring(PLATE_X, PLATE_Y, 296, 3, [214, 200, 174], 0.7);
  cv.ring(PLATE_X, PLATE_Y, 262, 2, [206, 192, 166], 0.45);
  // Gloss arc, upper left.
  cv.arc(PLATE_X, PLATE_Y, 310, 26, Math.PI * 0.95, Math.PI * 1.45, [255, 255, 255], 0.35);
}

function drawToast(cv: Canvas): void {
  // Soft shadow of the toast on the plate.
  cv.disc(PLATE_X + 7, PLATE_Y + 10, 208, (_x, _y, d) => [120, 96, 60, 0.14 * (1 - d)]);
  // Crumb: golden, lighter in the middle.
  const crumb = radial([
    [0, [244, 198, 128]],
    [0.6, [236, 182, 104]],
    [0.92, [218, 154, 69]],
    [1, [196, 128, 46]],
  ]);
  cv.wobblyDisc(PLATE_X, PLATE_Y, 204, 5, 7, 0.9, (_x, _y, d) => {
    const c = crumb(d);
    return [c[0], c[1], c[2], 1];
  });
  // Crust ring: darker, uneven, and clearly darker than the crumb.
  cv.wobblyDisc(PLATE_X, PLATE_Y, 204, 5, 7, 0.9, (_x, _y, d) => {
    if (d < 0.88) return [0, 0, 0, 0];
    const t = (d - 0.88) / 0.12;
    const c = mix([196, 130, 56], [110, 58, 14], t);
    return [c[0], c[1], c[2], 1];
  });
  // Inner toast edge: a thin darker line where crumb meets crust.
  cv.wobblyDisc(PLATE_X, PLATE_Y, 204, 5, 7, 0.9, (_x, _y, d) => {
    if (d < 0.86 || d > 0.89) return [0, 0, 0, 0];
    return [150, 92, 28, 0.8];
  });
  // Toasted speckles and darker toast spots.
  cv.speckle(PLATE_X, PLATE_Y, 190, 520, 2.2, [[190, 130, 55], [250, 214, 150], [172, 108, 38]], [0.35, 0.3, 0.3]);
  // A few darker toasted patches near the crust.
  for (let i = 0; i < 7; i++) {
    const ang = rng() * Math.PI * 2;
    const rr = 150 + rng() * 45;
    cv.solidDisc(PLATE_X + Math.cos(ang) * rr, PLATE_Y + Math.sin(ang) * rr, 10 + rng() * 14, [166, 104, 36], 0.28);
  }
  // Butter sheen on the crumb, upper left — kept faint so it reads as gloss.
  cv.ellipse(PLATE_X - 110, PLATE_Y - 95, 62, 34, () => [255, 224, 130, 0.12]);
}

function drawEgg(cv: Canvas): void {
  // Faint shadow of the white on the toast.
  cv.wobblyDisc(PLATE_X + 5, PLATE_Y + 6, 104, 5, 5, 2.1, (_x, _y, d) => [150, 110, 50, 0.12 * (1 - d)]);
  // Egg white: bright, slightly irregular, shading toward the edge.
  const white = radial([
    [0, [255, 253, 246]],
    [0.75, [253, 249, 238]],
    [1, [236, 228, 208]],
  ]);
  cv.wobblyDisc(PLATE_X, PLATE_Y, 102, 6, 5, 2.1, (_x, _y, d) => {
    const c = white(d);
    return [c[0], c[1], c[2], 1];
  });
  // Crisp outline so the white reads against the pale toast.
  cv.wobblyDisc(PLATE_X, PLATE_Y, 102, 6, 5, 2.1, (_x, _y, d) => {
    if (d < 0.93) return [0, 0, 0, 0];
    return [208, 196, 168, 0.55];
  });
  // Paprika specks on the white.
  for (let i = 0; i < 9; i++) {
    const ang = rng() * Math.PI * 2;
    const rr = 68 + rng() * 28;
    cv.solidDisc(PLATE_X + Math.cos(ang) * rr, PLATE_Y + Math.sin(ang) * rr, 1.6 + rng(), [178, 62, 22], 0.65);
  }
  // White gloss, upper left.
  cv.ellipse(PLATE_X - 52, PLATE_Y - 46, 30, 14, () => [255, 255, 255, 0.3]);
  // Yolk: deep orange edge, bright golden heart.
  const yolk = radial([
    [0, [255, 196, 26]],
    [0.45, [255, 166, 8]],
    [0.8, [246, 132, 0]],
    [1, [228, 110, 0]],
  ]);
  cv.disc(PLATE_X, PLATE_Y, 63, (_x, _y, d) => {
    const c = yolk(d);
    return [c[0], c[1], c[2], 1];
  });
  // Yolk dome shading: darker crescent at the bottom.
  cv.ellipse(PLATE_X, PLATE_Y + 34, 52, 22, () => [214, 96, 0, 0.28]);
  // Yolk rim.
  cv.ring(PLATE_X, PLATE_Y, 60, 3, [200, 92, 0], 0.35);
  // Gloss highlight on the yolk.
  cv.ellipse(PLATE_X - 22, PLATE_Y - 26, 21, 12, () => [255, 255, 255, 0.55]);
  cv.solidDisc(PLATE_X - 30, PLATE_Y - 32, 4, [255, 255, 255], 0.85);
}

function drawButter(cv: Canvas): void {
  // Melting pat of butter on the toast edge, lower right.
  const bx = PLATE_X + 128;
  const by = PLATE_Y + 128;
  cv.ellipse(bx + 4, by + 6, 34, 16, () => [255, 214, 90, 0.5]);
  cv.rotRect(bx, by, 46, 30, -0.35, [255, 222, 96], 1);
  cv.rotRect(bx, by, 46, 30, -0.35, [255, 240, 160], 0.35);
  cv.thickLine(bx - 16, by - 8, bx + 14, by - 12, 3, [255, 255, 255], 0.7);
}

function drawTomato(cv: Canvas, cx: number, cy: number, r: number): void {
  // Soft shadow on the plate.
  cv.solidEllipse(cx + 5, cy + 7, r, r * 0.82, [90, 60, 30], 0.14);
  const skin = radial([
    [0, [232, 84, 48]],
    [0.55, [216, 52, 24]],
    [0.9, [176, 26, 8]],
    [1, [150, 18, 6]],
  ]);
  cv.disc(cx, cy, r, (_x, _y, d) => {
    const c = skin(d);
    return [c[0], c[1], c[2], 1];
  });
  // Gloss.
  cv.ellipse(cx - r * 0.32, cy - r * 0.38, r * 0.34, r * 0.2, () => [255, 255, 255, 0.6]);
  cv.solidDisc(cx - r * 0.42, cy - r * 0.45, r * 0.07, [255, 255, 255], 0.8);
  // Blush on the underside.
  cv.ellipse(cx, cy + r * 0.55, r * 0.6, r * 0.3, () => [120, 10, 4, 0.35]);
  // Green star stem.
  const sx = cx;
  const sy = cy - r * 0.55;
  for (let i = 0; i < 5; i++) {
    const ang = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    cv.thickLine(sx, sy, sx + Math.cos(ang) * r * 0.3, sy + Math.sin(ang) * r * 0.3, 4, [46, 110, 32], 1);
  }
  cv.solidDisc(sx, sy, 4, [38, 96, 28], 1);
}

function drawPotatoWedge(cv: Canvas, cx: number, cy: number, rot: number, len: number): void {
  // Crispy golden wedge (rounded triangle), darker fried edge.
  const pts: Array<[number, number]> = [];
  const tip: [number, number] = [cx + Math.cos(rot) * len, cy + Math.sin(rot) * len];
  const back = rot + Math.PI;
  const perp = rot + Math.PI / 2;
  const hw = len * 0.34;
  pts.push(tip);
  pts.push([cx + Math.cos(back) * len * 0.5 + Math.cos(perp) * hw, cy + Math.sin(back) * len * 0.5 + Math.sin(perp) * hw]);
  pts.push([cx + Math.cos(back) * len * 0.5 - Math.cos(perp) * hw, cy + Math.sin(back) * len * 0.5 - Math.sin(perp) * hw]);
  // Shadow.
  const shPts = pts.map(([x, y]) => [x + 5, y + 7] as [number, number]);
  cv.solidPolygon(shPts, [90, 60, 30], 0.16);
  cv.polygon(pts, (x, y) => {
    const d = Math.hypot(x - cx, y - cy) / len;
    const c = mix([232, 176, 74], [186, 122, 32], Math.min(1, d));
    return [c[0], c[1], c[2], 1];
  });
  // Crispy darker edge along the tip.
  cv.thickLine(tip[0], tip[1], pts[1][0], pts[1][1], 4, [150, 92, 22], 0.5);
  cv.thickLine(tip[0], tip[1], pts[2][0], pts[2][1], 4, [150, 92, 22], 0.5);
  // Golden speckles.
  for (let i = 0; i < 12; i++) {
    const t = rng();
    const x = lerp(cx, tip[0], t) + (rng() - 0.5) * 22;
    const y = lerp(cy, tip[1], t) + (rng() - 0.5) * 22;
    cv.solidDisc(x, y, 2 + rng() * 2, [160, 100, 24], 0.4);
  }
  // Flaky salt.
  cv.solidDisc(cx + 6, cy - 4, 1.6, [255, 255, 255], 0.9);
  cv.solidDisc(cx - 10, cy + 8, 1.4, [255, 255, 255], 0.85);
}

function drawChives(cv: Canvas): void {
  const spots: Array<[number, number, number, number]> = [
    [PLATE_X - 150, PLATE_Y + 60, 0.7, 30],
    [PLATE_X - 120, PLATE_Y + 110, -0.4, 26],
    [PLATE_X + 140, PLATE_Y - 90, 1.1, 28],
    [PLATE_X + 60, PLATE_Y - 150, 0.2, 32],
    [PLATE_X - 60, PLATE_Y + 150, -1.0, 26],
    [PLATE_X + 170, PLATE_Y + 40, 0.5, 24],
    [PLATE_X - 190, PLATE_Y - 40, -0.8, 28],
    [PLATE_X + 30, PLATE_Y + 90, 0.9, 22],
    [PLATE_X - 40, PLATE_Y - 60, 0.3, 24],
    [PLATE_X + 110, PLATE_Y + 150, -0.6, 26],
  ];
  for (const [x, y, rot, len] of spots) {
    cv.rotRect(x, y, len, 5, rot, [47, 107, 31], 0.95);
    cv.rotRect(x, y, len, 2, rot, [110, 180, 70], 0.6);
  }
  // Parsley sprig near the top of the plate.
  const px = PLATE_X - 30;
  const py = PLATE_Y - 185;
  cv.thickLine(px, py, px + 26, py - 18, 3, [47, 107, 31], 1);
  cv.solidDisc(px + 30, py - 20, 9, [56, 122, 38], 1);
  cv.solidDisc(px + 16, py - 30, 8, [66, 134, 44], 1);
  cv.solidDisc(px + 40, py - 8, 8, [50, 112, 34], 1);
}

function drawSalt(cv: Canvas): void {
  for (let i = 0; i < 16; i++) {
    const ang = rng() * Math.PI * 2;
    const rr = 60 + rng() * 130;
    const x = PLATE_X + Math.cos(ang) * rr;
    const y = PLATE_Y + Math.sin(ang) * rr;
    cv.solidDisc(x, y, 1.2 + rng() * 0.8, [255, 255, 255], 0.75);
  }
}

function drawCoffee(cv: Canvas): void {
  const cx = 872;
  const cy = 128;
  // Shadow.
  cv.solidEllipse(cx + 8, cy + 10, 84, 78, [30, 16, 6], 0.3);
  // Saucer.
  const saucer = radial([
    [0, [250, 245, 235]],
    [0.8, [240, 232, 214]],
    [1, [220, 208, 184]],
  ]);
  cv.disc(cx, cy, 80, (_x, _y, d) => {
    const c = saucer(d);
    return [c[0], c[1], c[2], 1];
  });
  cv.ring(cx, cy, 66, 2, [206, 192, 166], 0.6);
  // Cup (seen from above).
  const cup = radial([
    [0, [238, 228, 210]],
    [0.85, [226, 212, 188]],
    [1, [198, 182, 152]],
  ]);
  cv.disc(cx, cy, 58, (_x, _y, d) => {
    const c = cup(d);
    return [c[0], c[1], c[2], 1];
  });
  // Coffee surface with a cream swirl.
  const coffee = radial([
    [0, [96, 58, 28]],
    [0.7, [74, 42, 18]],
    [1, [52, 28, 10]],
  ]);
  cv.disc(cx, cy, 46, (_x, _y, d) => {
    const c = coffee(d);
    return [c[0], c[1], c[2], 1];
  });
  cv.arc(cx, cy, 26, 7, 0.4, 4.4, [198, 152, 100], 0.75);
  cv.arc(cx, cy, 13, 5, 2.2, 5.6, [214, 170, 116], 0.7);
  cv.ellipse(cx - 16, cy - 18, 12, 7, () => [255, 240, 210, 0.35]);
  // Cup handle, peeking out to the right.
  cv.arc(cx + 52, cy, 16, 9, -1.1, 1.1, [226, 212, 188], 1);
}

function drawFork(cv: Canvas): void {
  // Simple fork at the right edge, handle down.
  const x = 928;
  const grad = (t: number): RGB => mix([216, 219, 224], [164, 168, 176], t);
  // Shadow.
  cv.fillRect(x + 8, 268, 34, 500, [30, 16, 6], 0.14);
  // Handle.
  for (let y = 330; y < 760; y++) {
    const t = (y - 330) / 430;
    const c = grad(Math.abs(Math.sin(t * Math.PI)));
    cv.fillRect(x + 12, y, 22, 1, c, 1);
  }
  cv.solidDisc(x + 23, 758, 11, [180, 184, 192], 1);
  // Neck widening into the head.
  cv.polygon(
    [[x + 12, 330], [x + 34, 330], [x + 40, 268], [x + 6, 268]],
    () => [196, 199, 204, 1],
  );
  // Four tines.
  for (let i = 0; i < 4; i++) {
    const tx = x + 6 + i * 9;
    cv.fillRect(tx, 208, 6, 62, [208, 211, 216], 1);
    cv.fillRect(tx, 208, 2, 62, [255, 255, 255], 0.5);
  }
  // Highlight down the handle.
  cv.fillRect(x + 15, 340, 3, 410, [255, 255, 255], 0.45);
}

function drawNapkin(cv: Canvas): void {
  // Linen napkin corner, bottom-left, pale blue check.
  const cx = 108;
  const cy = 928;
  const half = 132;
  const rot = -0.24;
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const x0 = Math.max(0, Math.floor(cx - half - half));
  const x1 = Math.min(W - 1, Math.ceil(cx + half + half));
  const y0 = Math.max(0, Math.floor(cy - half - half));
  const y1 = Math.min(H - 1, Math.ceil(cy + half + half));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const lx = dx * cos + dy * sin;
      const ly = -dx * sin + dy * cos;
      if (Math.abs(lx) > half || Math.abs(ly) > half) continue;
      const check = (Math.floor(lx / 26) + Math.floor(ly / 26)) % 2 === 0;
      const c: RGB = check ? [223, 232, 238] : [206, 219, 228];
      cv.blend(x, y, c[0], c[1], c[2], 0.95);
    }
  }
  // Fold line.
  cv.thickLine(cx - 90, cy - 60, cx + 60, cy - 110, 2, [170, 188, 200], 0.7);
}

function drawSteam(layer: Canvas): void {
  // Three soft wisps rising off the hot egg, up over the plate rim.
  const cols: Array<[number, number, number, number]> = [
    [PLATE_X - 70, 168, 30, 0.22],
    [PLATE_X + 10, 150, 36, 0.24],
    [PLATE_X + 85, 172, 28, 0.2],
  ];
  for (const [x, yTop, w, a] of cols) {
    layer.wavyLine(x, PLATE_Y - 90, x + 12, yTop, w, 16, 1.6, x, [255, 255, 255], a);
  }
}

function drawCaption(cv: Canvas): void {
  drawText(cv, "ONE EGG · ONE LEGENDARY BREAKFAST", PLATE_X, 906, 3, [90, 58, 26], 0.85);
  // Small rule lines flanking the caption.
  cv.fillRect(150, 918, 40, 2, [90, 58, 26], 0.5);
  cv.fillRect(834, 918, 40, 2, [90, 58, 26], 0.5);
}

function drawVignette(cv: Canvas): void {
  const cx = W / 2;
  const cy = H / 2;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const d = Math.sqrt(((x - cx) / (W / 2)) ** 2 + ((y - cy) / (H / 2)) ** 2);
      if (d > 0.85) {
        cv.blend(x, y, 40, 20, 6, 0.16 * (d - 0.85) / 0.55);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// PNG encoding (truecolor RGBA, per-scanline filter selection, zlib level 9)
// ---------------------------------------------------------------------------
const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodePNG(cv: Canvas): Buffer {
  const w = cv.w;
  const h = cv.h;
  // Quantize to RGBA bytes.
  const raw = Buffer.alloc(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const s = i * 4;
    raw[s] = Math.max(0, Math.min(255, Math.round(cv.data[s])));
    raw[s + 1] = Math.max(0, Math.min(255, Math.round(cv.data[s + 1])));
    raw[s + 2] = Math.max(0, Math.min(255, Math.round(cv.data[s + 2])));
    raw[s + 3] = Math.max(0, Math.min(255, Math.round(cv.data[s + 3] * 255)));
  }
  // Filter each scanline: try all five filters, keep the smallest
  // sum of absolute signed-byte values.
  const stride = w * 4;
  const filtered = Buffer.alloc(h * (stride + 1));
  const prev = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const row = raw.subarray(y * stride, (y + 1) * stride);
    let best: Buffer | null = null;
    let bestScore = Infinity;
    let bestF = 0;
    for (let f = 0; f <= 4; f++) {
      const out = Buffer.alloc(stride);
      for (let i = 0; i < stride; i++) {
        const left = i >= 4 ? row[i - 4] : 0;
        const up = prev[i];
        const upLeft = i >= 4 ? prev[i - 4] : 0;
        let pred = 0;
        if (f === 1) pred = left;
        else if (f === 2) pred = up;
        else if (f === 3) pred = (left + up) >> 1;
        else if (f === 4) {
          const p = left + up - upLeft;
          const pa = Math.abs(p - left);
          const pb = Math.abs(p - up);
          const pc = Math.abs(p - upLeft);
          pred = pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
        }
        out[i] = (row[i] - pred) & 0xff;
      }
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const v = out[i] >= 128 ? out[i] - 256 : out[i];
        score += Math.abs(v);
      }
      if (score < bestScore) {
        bestScore = score;
        best = out;
        bestF = f;
      }
    }
    filtered[y * (stride + 1)] = bestF;
    (best as Buffer).copy(filtered, y * (stride + 1) + 1);
    row.copy(prev);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", idat),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main(): void {
  const outPath = process.env.OUTPUT_PATH ?? "/output/entry.png";
  const base = new Canvas(W, H);
  const shadow = new Canvas(W, H);
  const steam = new Canvas(W, H);

  drawTable(base);
  drawPlateShadow(shadow);
  shadow.blur(16);
  shadow.compositeOver(base);

  drawPlate(base);
  drawToast(base);
  drawEgg(base);
  drawButter(base);
  drawTomato(base, 345, 615, 38);
  drawTomato(base, 702, 552, 36);
  drawTomato(base, 660, 340, 33);
  drawPotatoWedge(base, 375, 350, -0.6, 78);
  drawPotatoWedge(base, 690, 430, 2.4, 72);
  drawChives(base);
  drawSalt(base);
  drawCoffee(base);
  drawFork(base);
  drawNapkin(base);

  drawSteam(steam);
  steam.blur(7);
  steam.compositeOver(base);

  drawCaption(base);
  drawVignette(base);

  const png = encodePNG(base);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, png);
}

main();
