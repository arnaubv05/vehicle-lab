// Rasterizado de polígonos a la máscara de la malla y generación de sondas de superficie.
// Coordenadas de red: la celda (i, j) tiene su centro en (i, j).
import { CELL } from '../lbm/d2q9.js';

/** Crea la máscara vacía con los contornos del dominio. */
export function makeMask(nx, ny, { top = 'free', bottom = 'free', groundSpeed = 1, sponge = 0.12 } = {}) {
  const m = new Float32Array(nx * ny * 4);
  const set = (x, y, t, ux = 0, uy = 0) => { const k = 4 * (y * nx + x); m[k] = t; m[k + 1] = ux; m[k + 2] = uy; };
  const nS = Math.max(4, Math.round(sponge * nx));
  for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const k = 4 * (y * nx + x);
    const s = x > nx - 1 - nS ? (x - (nx - 1 - nS)) / nS : 0;
    m[k + 3] = s * s;
  }
  for (let y = 0; y < ny; y++) { set(0, y, CELL.DIRICHLET, 1, 0); set(nx - 1, y, CELL.OUTLET); }
  const edge = (y, kind) => {
    for (let x = 0; x < nx; x++) {
      if (kind === 'free') set(x, y, CELL.DIRICHLET, 1, 0);
      else if (kind === 'moving') set(x, y, CELL.WALL, groundSpeed, 0);
      else set(x, y, CELL.WALL, 0, 0); // 'wall' / 'fixed'
    }
  };
  edge(0, bottom); edge(ny - 1, top);
  // El bounce-back con pared móvil es inestable con τ cerca de 0.5 (las perturbaciones de redondeo
  // crecen junto a la pared). Una capa de 3 celdas con viscosidad algo mayor lo estabiliza; como el
  // suelo se mueve a U∞, ahí apenas hay cizalladura y el efecto sobre el flujo es pequeño.
  const damp = (y, k) => { for (let x = 0; x < nx; x++) { const i = 4 * (y * nx + x) + 3; m[i] = Math.max(m[i], 0.3 * (1 - k / 3)); } };
  if (bottom === 'moving') for (let k = 0; k < 3; k++) damp(1 + k, k);
  if (top === 'moving') for (let k = 0; k < 3; k++) damp(ny - 2 - k, k);
  return m;
}

/**
 * Rellena un polígono cerrado (lista de [x, y] en celdas) con el tipo dado.
 * wall(x, y) → [ux, uy] opcional: velocidad de la pared en unidades de U∞.
 * Devuelve el número de celdas marcadas.
 */
export function fillPolygon(mask, nx, ny, pts, type = CELL.BODY, wall = null) {
  let count = 0;
  let ymin = Infinity, ymax = -Infinity;
  for (const p of pts) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
  const j0 = Math.max(1, Math.ceil(ymin)), j1 = Math.min(ny - 2, Math.floor(ymax));
  const n = pts.length;
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    xs.length = 0;
    for (let k = 0; k < n; k++) {
      const a = pts[k], b = pts[(k + 1) % n];
      if ((a[1] <= j && b[1] > j) || (b[1] <= j && a[1] > j)) {
        xs.push(a[0] + (j - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
    }
    xs.sort((u, v) => u - v);
    for (let q = 0; q + 1 < xs.length; q += 2) {
      const i0 = Math.max(1, Math.ceil(xs[q])), i1 = Math.min(nx - 2, Math.floor(xs[q + 1]));
      for (let i = i0; i <= i1; i++) {
        const k = 4 * (j * nx + i);
        mask[k] = type;
        if (wall) { const w = wall(i, j); mask[k + 1] = w[0]; mask[k + 2] = w[1]; } else { mask[k + 1] = 0; mask[k + 2] = 0; }
        count++;
      }
    }
  }
  return count;
}

/**
 * Rellena varios contornos a la vez con la regla par-impar: un contorno dentro de otro es un hueco
 * (por ejemplo, una ventana o una toma de aire cortada por el plano). Devuelve las celdas marcadas.
 */
export function fillPolygonsEvenOdd(mask, nx, ny, loops, type = CELL.BODY) {
  let count = 0, ymin = Infinity, ymax = -Infinity;
  for (const pts of loops) for (const p of pts) { ymin = Math.min(ymin, p[1]); ymax = Math.max(ymax, p[1]); }
  const j0 = Math.max(1, Math.ceil(ymin)), j1 = Math.min(ny - 2, Math.floor(ymax));
  const xs = [];
  for (let j = j0; j <= j1; j++) {
    xs.length = 0;
    for (const pts of loops) {
      const n = pts.length;
      for (let k = 0; k < n; k++) {
        const a = pts[k], b = pts[(k + 1) % n];
        if ((a[1] <= j && b[1] > j) || (b[1] <= j && a[1] > j)) xs.push(a[0] + (j - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
      }
    }
    xs.sort((u, v) => u - v);
    for (let q = 0; q + 1 < xs.length; q += 2) {
      const i0 = Math.max(1, Math.ceil(xs[q])), i1 = Math.min(nx - 2, Math.floor(xs[q + 1]));
      for (let i = i0; i <= i1; i++) { const k = 4 * (j * nx + i); mask[k] = type; mask[k + 1] = 0; mask[k + 2] = 0; count++; }
    }
  }
  return count;
}

/** ¿Está el punto dentro del polígono? (regla par-impar) */
export function pointInPolygon(p, pts) {
  let inside = false;
  for (let k = 0, m = pts.length - 1; k < pts.length; m = k++) {
    const a = pts[k], b = pts[m];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Disco (para el pincel y el cilindro). */
export function fillDisc(mask, nx, ny, cx, cy, r, type, wall = null) {
  let count = 0;
  for (let j = Math.max(1, Math.floor(cy - r)); j <= Math.min(ny - 2, Math.ceil(cy + r)); j++)
    for (let i = Math.max(1, Math.floor(cx - r)); i <= Math.min(nx - 2, Math.ceil(cx + r)); i++) {
      if ((i - cx) ** 2 + (j - cy) ** 2 > r * r) continue;
      const k = 4 * (j * nx + i);
      mask[k] = type;
      if (wall) { const w = wall(i, j); mask[k + 1] = w[0]; mask[k + 2] = w[1]; } else if (type === CELL.FLUID) { mask[k + 1] = 0; mask[k + 2] = 0; }
      count++;
    }
  return count;
}

export function polygonArea(pts) {
  let a = 0;
  for (let k = 0; k < pts.length; k++) { const p = pts[k], q = pts[(k + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
  return a / 2;
}

/**
 * Sondas de superficie repartidas por longitud de arco sobre un polígono antihorario.
 * meta(k) → { side, s } por vértice (lado +1 extradós / −1 intradós y abscisa para las gráficas).
 * Devuelve [{x, y, nx, ny, tx, ty, ds, side, s, elem}] con la normal hacia fuera y la tangente
 * orientada en el sentido esperado del flujo.
 */
export function surfaceProbes(pts, { spacing = 2, meta = null, elem = 0, flowSign = null } = {}) {
  const n = pts.length;
  const segs = [];
  let L = 0;
  for (let k = 0; k < n; k++) {
    const a = pts[k], b = pts[(k + 1) % n];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    segs.push({ k, a, b, l, s0: L });
    L += l;
  }
  const count = Math.max(8, Math.round(L / spacing));
  const out = [];
  let si = 0;
  for (let q = 0; q < count; q++) {
    const s = (q + 0.5) * L / count;
    while (si < segs.length - 1 && segs[si].s0 + segs[si].l < s) si++;
    const g = segs[si];
    if (g.l === 0) continue;
    const u = (s - g.s0) / g.l;
    const x = g.a[0] + u * (g.b[0] - g.a[0]), y = g.a[1] + u * (g.b[1] - g.a[1]);
    const tx = (g.b[0] - g.a[0]) / g.l, ty = (g.b[1] - g.a[1]) / g.l;
    let side = ty === 0 && tx === 0 ? 1 : null, sv = null;
    if (meta) {
      const m0 = meta(g.k), m1 = meta((g.k + 1) % n);
      side = u < 0.5 ? m0.side : m1.side;
      sv = m0.s + u * (m1.s - m0.s);
      if (m0.side !== m1.side) sv = u < 0.5 ? m0.s : m1.s;
    }
    const nxo = ty, nyo = -tx; // normal exterior de un polígono antihorario
    const fs = flowSign ? flowSign(side, tx, ty) : (side ?? Math.sign(tx || 1));
    out.push({ x, y, nx: nxo, ny: nyo, tx: tx * fs, ty: ty * fs, ds: L / count, side: side ?? (nyo >= 0 ? 1 : -1), s: sv ?? x, elem });
  }
  return out;
}

export const transform = (pts, { scale = 1, rot = 0, px = 0, py = 0, tx = 0, ty = 0, flipY = false }) => {
  const c = Math.cos(rot), s = Math.sin(rot);
  return pts.map(([x, y]) => {
    let X = x - px, Y = (flipY ? -y : y) - py;
    const xr = c * X - s * Y, yr = s * X + c * Y;
    return [(xr + px) * scale + tx, (yr + py) * scale + ty];
  });
};
