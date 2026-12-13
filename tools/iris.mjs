// Run with node tools/iris.mjs only when changing the artwork. No runtime noise cost.
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const size = 1152;
const pixels = Buffer.alloc(size * size * 3);
let seed = 3061;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
const grid = Float32Array.from({ length: 512 * 512 }, random);
const mix = (a, b, t) => a + (b - a) * t;
const ramp = t => t * t * (3 - 2 * t);
const smooth = (a, b, x) => ramp(Math.min(1, Math.max(0, (x - a) / (b - a))));
const ridge = t => 1 / (1 + t * t);
const at = (x, y) => grid[(x & 511) + ((y & 511) << 9)];
function noise(x, y) {
  const i = Math.floor(x), j = Math.floor(y);
  const u = ramp(x - i), v = ramp(y - j);
  return mix(mix(at(i,j), at(i+1,j), u), mix(at(i,j+1), at(i+1,j+1), u), v) - 0.5;
}

for (let i = 0; i < size * size; i++) {
  const x = (i % size + 0.5) * 2 / size - 1;
  const y = (Math.floor(i / size) + 0.5) * 2 / size - 1;
  const r = Math.hypot(x, y);
  if (r < 0.225 || r > 1) continue;

  // Periodic angular coordinates keep the fibres continuous across the seam.
  const a = Math.atan2(y, x) / (2 * Math.PI);
  const fleck = noise(x * 68, y * 68) + 0.52 * noise(x * 175, y * 175);
  const wash = noise(x * 5, y * 5) + 0.45 * noise(x * 13, y * 13);
  const collar = 0.467 + 0.142 * noise(a * 64, 5) + 0.088 * noise(a * 128, 41)
    + 0.048 * noise(a * 256, 31) + 0.018 * fleck;
  const d = r - collar;
  // Branching radial bundles bend most where they cross the collarette.
  const bend = (0.009 + 0.015 * ridge(d * 8)) * noise(a * 64, r * 6)
    + 0.005 * noise(a * 128, r * 14) + 0.0018 * fleck;
  const u = a + bend;
  const bundle = noise(u * 128, r * 3) + 0.54 * noise(u * 256, r * 5);
  const thread = noise(u * 512, r * 8) + 0.66 * noise(u * 1024, r * 14)
    + 0.45 * noise((a - bend * 0.4) * 512, r * 4);
  const crypt = smooth(-0.44, 0.22, bundle + 0.41 * wash);
  const vein = ridge((thread + 0.24 * bundle) * 13);
  const fold = Math.cos(175 * r + 8 * wash + 1.7 * fleck) * smooth(0.63, 0.87, r);
  const lace = ridge(d * 125) + 0.4 * ridge((d - 0.028 - 0.02 * wash) * 160);
  const flare = ridge((r - 0.28 + 0.015 * fleck) * 50);
  const grit = random() - 0.5;
  const light = 0.72 + 0.42 * wash - 0.19 * y - 0.08 * x + 0.28 * noise(a * 16, 1);
  const fibre = (0.18 + 0.6 * crypt) * (0.45 + 0.56 * thread + 0.58 * vein + 0.22 * fleck + 0.26 * grit);
  const level = Math.max(0, (fibre + 0.05 * fold + 0.14 * flare
    + (0.28 + 0.22 * fleck + 0.2 * thread) * lace) * light);
  const amber = smooth(0.19, -0.08, d + 0.24 * bundle - 0.15 * wash + 0.042 * fleck);
  const blue = smooth(-0.32, 0.38, wash - 0.36 * bundle);
  const rim = smooth(1, 0.82, r) * smooth(0.226, 0.276, r);
  const glint = Math.pow(level, 2) * 165 + (random() > 0.993 ? 135 * random() : 0);
  const cool = [mix(42, 108, blue), mix(163, 184, blue), mix(197, 241, blue)];
  const warm = [362, 192, 55];
  for (let c = 0; c < 3; c++) {
    const tone = mix(cool[c], warm[c], amber);
    pixels[3 * i + c] = Math.min(255, (level * tone + glint) * rim);
  }
}

await sharp(pixels, { raw: { width: size, height: size, channels: 3 } })
  .webp({ quality: 86, effort: 5 }).toFile(fileURLToPath(new URL('../src/assets/iris.webp', import.meta.url)));
