const finishes = {
  brass:  [0.32, 0.80, 22, 255 * 0.72, 236 * 0.62, 176 * 0.44],
  walnut: [0.34, 0.86, 16, 245, 208, 160],
  slate:  [0.44, 0.70, 20, 240, 246, 255],
  rag:    [0.62, 0.44, 28, 255, 250, 240],
  maple:  [0.36, 0.74, 14, 255, 245, 220],
};

export function cacheFinish(buffer, i, nx, ny, nz, r, g, b, occlusion, gloss) {
  const j = 7 * i;
  buffer[j] = nx;
  buffer[j + 1] = ny;
  buffer[j + 2] = nz;
  buffer[j + 3] = r * occlusion;
  buffer[j + 4] = g * occlusion;
  buffer[j + 5] = b * occlusion;
  buffer[j + 6] = gloss;
}

function highlight(h, power) {
  const h2 = h * h;
  const h4 = h2 * h2;
  const h8 = h4 * h4;
  const h16 = h8 * h8;
  switch (power) {
    case 22: return h16 * h4 * h2;
    case 16: return h16;
    case 20: return h16 * h4;
    case 28: return h16 * h8 * h4;
    case 14: return h8 * h4 * h2;
  }
}

export function relight(pixels, buf, material, risk, lx, ly, lz, hx, hy, hz) {
  const [ambient, diffuse, power, red, green, blue] = finishes[material];
  const brushed = material === "brass";
  for (let j = 0, o = 0; j < buf.length; j += 7, o += 4) {
    const x = buf[j], y = buf[j + 1], z = buf[j + 2];
    const shade = ambient + diffuse * Math.max(0, x * lx + y * ly + z * lz);
    let h = Math.max(0, x * hx + y * hy + z * hz);
    if (brushed) h *= Math.max(0, 1 - Math.abs(y * hx - x * hy) * 0.55);
    const spec = highlight(h, power) * buf[j + 6];
    let r = buf[j + 3] * shade + red * spec;
    let g = buf[j + 4] * shade + green * spec;
    let b = buf[j + 5] * shade + blue * spec;
    if (risk) {
      const k = risk[o >> 2];
      if (k === 2) {
        r = r * 0.22 + 245 * 0.78;
        g = g * 0.22 + 34 * 0.78;
        b = b * 0.22 + 56 * 0.78;
      } else if (k === 1) {
        r = r * 0.42 + 248 * 0.58;
        g = g * 0.42 + 124 * 0.58;
        b = b * 0.42 + 28 * 0.58;
      }
    }
    pixels[o] = r;
    pixels[o + 1] = g;
    pixels[o + 2] = b;
  }
}
