// Modelo 3D importado: unidades, orientación respecto al túnel, colocación sobre el suelo, cortes 2D
// y área frontal. Ejes del túnel (mundo): X en el sentido del flujo (el morro en X = 0), Y lateral, Z arriba.

import { meshStats } from './meshio.js';

export const AXES = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];
export const UNITS = { mm: 0.001, cm: 0.01, m: 1, in: 0.0254 };
const axisVec = a => { const v = [0, 0, 0]; v['XYZ'.indexOf(a[1])] = a[0] === '-' ? -1 : 1; return v; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export class Model3D {
  /** @param mesh resultado de parseMesh (o de un generador) en unidades del archivo */
  constructor(mesh, name, opts = {}) {
    this.mesh = mesh; this.name = name;
    this.stats = meshStats(mesh.tris);
    const b = this.stats.bbox, ext = [b[3] - b[0], b[4] - b[1], b[5] - b[2]];
    const big = Math.max(...ext);
    // unidades: un coche o una pieza de coche en metros mide < 10; en mm, cientos o miles
    this.units = opts.units || (big > 30 ? 'mm' : 'm');
    // orientación: el eje más largo es el longitudinal; convención de automoción en CATIA: X hacia atrás, Z arriba
    const li = ext.indexOf(big);
    this.nose = opts.nose || '-' + 'XYZ'[li];
    this.up = opts.up || (li === 2 ? '+Y' : '+Z');
    this.ride = opts.ride ?? 0;          // mm de altura extra sobre el suelo (el punto más bajo toca el suelo con 0)
    this.update();
  }

  /** Recalcula la geometría en ejes del túnel (metros). Devuelve un mensaje de error si la orientación no es válida. */
  update() {
    const nose = axisVec(this.nose), up = axisVec(this.up);
    if (Math.abs(dot(nose, up)) > 0.5) { this.error = 'El eje del morro y el eje vertical no pueden ser el mismo.'; return this.error; }
    this.error = null;
    const ex = nose.map(v => -v);                // el flujo va de morro a cola
    const ez = up, ey = cross(ez, ex);
    const s = UNITS[this.units], src = this.mesh.tris, n = src.length;
    const out = new Float32Array(n);
    const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < n; i += 3) {
      const p = [src[i] * s, src[i + 1] * s, src[i + 2] * s];
      const q = [dot(p, ex), dot(p, ey), dot(p, ez)];
      for (let a = 0; a < 3; a++) { out[i + a] = q[a]; mn[a] = Math.min(mn[a], q[a]); mx[a] = Math.max(mx[a], q[a]); }
    }
    const off = [-mn[0], -(mn[1] + mx[1]) / 2, -mn[2] + this.ride / 1000];
    for (let i = 0; i < n; i += 3) for (let a = 0; a < 3; a++) out[i + a] += off[a];
    this.tris = out;
    this.dims = { length: mx[0] - mn[0], width: mx[1] - mn[1], height: mx[2] - mn[2], zMin: this.ride / 1000 };
    this.dims.zMax = this.dims.zMin + this.dims.height;
    this.frontal = null;
    return null;
  }

  /** Área frontal (proyección sobre el plano YZ) en m², por rasterizado fino. */
  frontalArea(res = 400) {
    if (this.frontal) return this.frontal;
    const { width: W, height: H, zMin } = this.dims;
    const nyp = res, nzp = Math.max(8, Math.round(res * H / W));
    const dy = W / nyp, dz = H / nzp;
    const img = new Uint8Array(nyp * nzp);
    const t = this.tris;
    for (let o = 0; o < t.length; o += 9) {
      const y0 = (t[o + 1] + W / 2) / dy, z0 = (t[o + 2] - zMin) / dz, y1 = (t[o + 4] + W / 2) / dy, z1 = (t[o + 5] - zMin) / dz, y2 = (t[o + 7] + W / 2) / dy, z2 = (t[o + 8] - zMin) / dz;
      const den = (z1 - z2) * (y0 - y2) + (y2 - y1) * (z0 - z2);
      if (Math.abs(den) < 1e-12) continue;
      const i0 = Math.max(0, Math.floor(Math.min(y0, y1, y2))), i1 = Math.min(nyp - 1, Math.ceil(Math.max(y0, y1, y2)));
      const j0 = Math.max(0, Math.floor(Math.min(z0, z1, z2))), j1 = Math.min(nzp - 1, Math.ceil(Math.max(z0, z1, z2)));
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
        const py = i + 0.5, pz = j + 0.5;
        const a = ((z1 - z2) * (py - y2) + (y2 - y1) * (pz - z2)) / den, b = ((z2 - z0) * (py - y2) + (y0 - y2) * (pz - z2)) / den;
        if (a >= 0 && b >= 0 && a + b <= 1) img[j * nyp + i] = 1;
      }
    }
    let c = 0; for (const v of img) c += v;
    this.frontal = c * dy * dz;
    return this.frontal;
  }

  /**
   * Corte por un plano: 'xz' (longitudinal, a la distancia y = pos del plano de simetría) o 'xy'
   * (horizontal, a la altura z = pos). Devuelve los contornos en metros en las coordenadas del plano
   * ([x, z] o [x, y]) y cuántas cadenas quedaron abiertas (malla con agujeros).
   */
  section(plane, pos) {
    const ax = plane === 'xz' ? 1 : 2, u = 0, v = plane === 'xz' ? 2 : 1;
    const t = this.tris, eps = this.stats.diag * UNITS[this.units] * 1e-7;
    const c = pos + eps * 3.1;                   // desplazamiento mínimo: evita vértices exactamente en el plano
    const segs = [];
    for (let o = 0; o < t.length; o += 9) {
      const d = [t[o + ax] - c, t[o + 3 + ax] - c, t[o + 6 + ax] - c];
      if ((d[0] > 0 && d[1] > 0 && d[2] > 0) || (d[0] < 0 && d[1] < 0 && d[2] < 0)) continue;
      const pts = [];
      for (let k = 0; k < 3; k++) {
        const a = k, b = (k + 1) % 3;
        if ((d[a] < 0) !== (d[b] < 0)) {
          const f = d[a] / (d[a] - d[b]);
          pts.push([t[o + 3 * a + u] + f * (t[o + 3 * b + u] - t[o + 3 * a + u]), t[o + 3 * a + v] + f * (t[o + 3 * b + v] - t[o + 3 * a + v])]);
        }
      }
      if (pts.length === 2) segs.push(pts);
    }
    return stitch(segs, Math.max(eps * 10, 1e-7));
  }
}

/** Une segmentos en contornos cerrados (y cadenas abiertas si la malla no es estanca). */
function stitch(segs, eps) {
  const key = p => `${Math.round(p[0] / eps)},${Math.round(p[1] / eps)}`;
  const adj = new Map();
  segs.forEach((s, i) => { for (let e = 0; e < 2; e++) { const k = key(s[e]); if (!adj.has(k)) adj.set(k, []); adj.get(k).push([i, e]); } });
  const used = new Uint8Array(segs.length);
  const loops = [];
  let open = 0;
  const walk = (i, fromEnd) => {
    const chain = [segs[i][fromEnd], segs[i][1 - fromEnd]];
    used[i] = 1;
    for (;;) {
      const k = key(chain[chain.length - 1]);
      const nxt = (adj.get(k) || []).find(([j]) => !used[j]);
      if (!nxt) break;
      const [j, e] = nxt; used[j] = 1;
      chain.push(segs[j][1 - e]);
    }
    return chain;
  };
  for (let i = 0; i < segs.length; i++) {
    if (used[i]) continue;
    let chain = walk(i, 0);
    const closed = key(chain[0]) === key(chain[chain.length - 1]);
    if (!closed) {
      // extender también hacia atrás desde el primer punto
      const back = [];
      for (;;) {
        const k = key(back.length ? back[back.length - 1] : chain[0]);
        const nxt = (adj.get(k) || []).find(([j]) => !used[j]);
        if (!nxt) break;
        const [j, e] = nxt; used[j] = 1;
        back.push(segs[j][1 - e]);
      }
      chain = back.reverse().concat(chain);
    }
    const isClosed = key(chain[0]) === key(chain[chain.length - 1]);
    if (isClosed) chain.pop();
    else open++;
    if (chain.length < 3) continue;
    const pts = simplify(chain, eps * 50);
    let a = 0;
    for (let k = 0; k < pts.length; k++) { const p = pts[k], q = pts[(k + 1) % pts.length]; a += p[0] * q[1] - q[0] * p[1]; }
    if (pts.length >= 3 && Math.abs(a / 2) > (eps * 200) ** 2) loops.push({ pts, closed: isClosed, area: a / 2 });   // fuera contornos degenerados
  }
  return { loops, open };
}

/** Quita vértices casi alineados o casi repetidos (Douglas-Peucker sobre el contorno). */
function simplify(pts, tol) {
  if (pts.length < 8) return pts;
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const stack = [[0, pts.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = pts[a], [bx, by] = pts[b], ex = bx - ax, ey = by - ay, l = Math.hypot(ex, ey) || 1;
    let best = -1, bd = tol;
    for (let k = a + 1; k < b; k++) { const d = Math.abs((pts[k][0] - ax) * ey - (pts[k][1] - ay) * ex) / l; if (d > bd) { bd = d; best = k; } }
    if (best > 0) { keep[best] = 1; stack.push([a, best], [best, b]); }
  }
  return pts.filter((_, k) => keep[k]);
}

/**
 * Cuerpo de Ahmed (Ahmed, Ramm y Faltin, 1984): la referencia clásica de la aerodinámica del automóvil.
 * 1044 × 389 × 288 mm, frontal redondeado con R = 100 mm, luneta inclinada de 222 mm a `slant` grados,
 * a 50 mm del suelo. En mm, con la convención de CATIA: X hacia atrás (morro en X = 0), Y lateral, Z arriba.
 * Sin los cuatro soportes cilíndricos del ensayo.
 */
export function ahmedBody(slant = 25) {
  const L = 1044, W = 389, H = 288, R = 100, Ls = 222, phi = slant * Math.PI / 180;
  const xs0 = L - Ls * Math.cos(phi), drop = Ls * Math.sin(phi);
  const st = [];
  for (let k = 0; k <= 14; k++) st.push(R * (1 - Math.cos(Math.PI / 2 * k / 14)));   // redondeo frontal
  for (let k = 1; k <= 4; k++) st.push(R + (xs0 - R) * k / 4);
  for (let k = 1; k <= 6; k++) st.push(xs0 + (L - xs0) * k / 6);
  const sec = x => {
    const d = Math.min(x, R), rho = Math.sqrt(Math.max(0, R * R - (R - d) ** 2));
    const hw = W / 2 - R + rho, zlo = R - rho;
    const ztop = (x < R ? H - R + rho : H) - (x > xs0 ? (x - xs0) / (L - xs0) * drop : 0);
    return { hw, zlo, ztop };
  };
  const NS = 6;                                   // puntos por lado del contorno rectangular
  const ring = x => {
    const { hw, zlo, ztop } = sec(x), pts = [];
    const c = [[-hw, zlo], [hw, zlo], [hw, ztop], [-hw, ztop]];
    for (let s = 0; s < 4; s++) for (let k = 0; k < NS; k++) {
      const a = c[s], b = c[(s + 1) % 4], f = k / NS;
      pts.push([x, a[0] + f * (b[0] - a[0]), a[1] + f * (b[1] - a[1])]);
    }
    return pts;
  };
  const rings = st.map(ring), M = 4 * NS, tri = [];
  const T = (a, b, c) => tri.push(...a, ...b, ...c);
  for (let r = 0; r + 1 < rings.length; r++) for (let k = 0; k < M; k++) {
    const a = rings[r][k], b = rings[r][(k + 1) % M], c = rings[r + 1][(k + 1) % M], d = rings[r + 1][k];
    T(a, b, c); T(a, c, d);            // normales hacia fuera, igual que las tapas
  }
  const cap = (rg, flip) => {
    const cx = rg[0][0], cy = rg.reduce((s, p) => s + p[1], 0) / M, cz = rg.reduce((s, p) => s + p[2], 0) / M;
    for (let k = 0; k < M; k++) { const a = rg[k], b = rg[(k + 1) % M]; flip ? T([cx, cy, cz], a, b) : T([cx, cy, cz], b, a); }
  };
  cap(rings[0], false); cap(rings[rings.length - 1], true);
  const tris = Float32Array.from(tri);
  // normales hacia fuera: volumen positivo
  let vol = 0;
  for (let o = 0; o < tris.length; o += 9) vol += (tris[o] * (tris[o + 4] * tris[o + 8] - tris[o + 5] * tris[o + 7]) - tris[o + 1] * (tris[o + 3] * tris[o + 8] - tris[o + 5] * tris[o + 6]) + tris[o + 2] * (tris[o + 3] * tris[o + 7] - tris[o + 4] * tris[o + 6])) / 6;
  if (vol < 0) for (let o = 0; o < tris.length; o += 9) for (let a = 0; a < 3; a++) { const tmp = tris[o + 3 + a]; tris[o + 3 + a] = tris[o + 6 + a]; tris[o + 6 + a] = tmp; }
  return { tris, solids: [{ name: `Cuerpo de Ahmed ${slant}°`, start: 0, count: tris.length / 9 }], format: 'generado' };
}
