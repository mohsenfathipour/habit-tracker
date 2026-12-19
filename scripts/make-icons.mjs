// Generates PNG app icons (indigo rounded square + white check) with no dependencies.
import { deflateSync, crc32 } from 'node:zlib';
import { writeFileSync } from 'node:fs';

const BG = [0x5b, 0x5b, 0xd6];
const FG = [255, 255, 255];
const CHECK = [[0.30, 0.52], [0.44, 0.66], [0.71, 0.37]]; // unit coords
const STROKE = 0.09;

function distToSegment(px, py, [ax, ay], [bx, by]) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

function inRoundedRect(x, y, r) {
  if (r === 0) return true;
  const cx = Math.min(Math.max(x, r), 1 - r), cy = Math.min(Math.max(y, r), 1 - r);
  return Math.hypot(x - cx, y - cy) <= r;
}

function render(size, { radius, scale }) {
  const SS = 4; // supersampling
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const u = (x + (sx + 0.5) / SS) / size, v = (y + (sy + 0.5) / SS) / size;
          if (!inRoundedRect(u, v, radius)) continue;
          bg++;
          // Scale the check mark about the centre (smaller for maskable safe zone).
          const cu = 0.5 + (u - 0.5) / scale, cv = 0.5 + (v - 0.5) / scale;
          const d = Math.min(distToSegment(cu, cv, CHECK[0], CHECK[1]), distToSegment(cu, cv, CHECK[1], CHECK[2]));
          if (d <= STROKE / 2) fg++;
        }
      }
      const n = SS * SS, a = bg / n, f = bg ? fg / bg : 0, i = (y * size + x) * 4;
      for (let c = 0; c < 3; c++) px[i + c] = Math.round(BG[c] * (1 - f) + FG[c] * f);
      px[i + 3] = Math.round(a * 255);
    }
  }
  return encodePng(size, px);
}

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td) >>> 0);
  return Buffer.concat([len, td, crc]);
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const out = new URL('../public/icons/', import.meta.url);
writeFileSync(new URL('icon-192.png', out), render(192, { radius: 0.22, scale: 1 }));
writeFileSync(new URL('icon-512.png', out), render(512, { radius: 0.22, scale: 1 }));
writeFileSync(new URL('icon-maskable-512.png', out), render(512, { radius: 0, scale: 0.8 }));
writeFileSync(new URL('apple-touch-icon.png', out), render(180, { radius: 0, scale: 1 }));
console.log('Icons written to public/icons/');
