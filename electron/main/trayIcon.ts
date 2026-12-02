import zlib from 'node:zlib';

/**
 * C1 tray icon, drawn in code so there is no image file to ship: a rounded square in the Clay
 * focus colour with two dark panes side by side. Returns PNG bytes for a `size`×`size` icon.
 */
export function renderTrayIconPng(size: number): Buffer {
  const accent = [0xd9, 0x77, 0x57];
  const dark = [0x14, 0x14, 0x13];
  const rgba = Buffer.alloc(size * size * 4);
  const r = size * 0.22; // corner radius
  const pad = Math.max(1, Math.round(size * 0.22));
  const gap = Math.max(1, Math.round(size * 0.09));
  const mid = size / 2;
  const insideRounded = (x: number, y: number) => {
    const cx = Math.min(Math.max(x, r), size - r);
    const cy = Math.min(Math.max(y, r), size - r);
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;
      if (!insideRounded(px, py)) continue;
      const inPanes = py >= pad && py <= size - pad && px >= pad && px <= size - pad && Math.abs(px - mid) > gap / 2;
      const c = inPanes ? dark : accent;
      rgba[i] = c[0];
      rgba[i + 1] = c[1];
      rgba[i + 2] = c[2];
      rgba[i + 3] = 255;
    }
  }
  return encodePng(size, size, rgba);
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(width: number, height: number, rgba: Buffer): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
