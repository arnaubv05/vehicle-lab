// Trazada ideal: offsets laterales n_i sobre la línea central que minimizan
//    E = Σ |p_{i-1} - 2 p_i + p_{i+1}|²  +  λ Σ |p_{i+1} - p_i|²
// (curvatura discreta + un pequeño término de longitud) con |n_i| ≤ w/2 − margen.
// Se resuelve por descenso por coordenadas proyectado (Gauss-Seidel con sobre-relajación),
// de lo grueso a lo fino (24 m → 12 m → 6 m → 3 m) para que converjan las longitudes de onda largas.

export class Path {
  constructor(x, y, extra = {}) {
    const N = x.length;
    this.N = N; this.x = x; this.y = y;
    this.s = new Float64Array(N); this.tx = new Float64Array(N); this.ty = new Float64Array(N);
    this.nx = new Float64Array(N); this.ny = new Float64Array(N); this.heading = new Float64Array(N);
    this.kappa = new Float64Array(N);
    let L = 0;
    for (let i = 0; i < N; i++) {
      this.s[i] = L;
      const j = (i + 1) % N;
      L += Math.hypot(x[j] - x[i], y[j] - y[i]);
    }
    this.length = L;
    for (let i = 0; i < N; i++) {
      const a = (i - 1 + N) % N, b = (i + 1) % N;
      let dx = x[b] - x[a], dy = y[b] - y[a];
      const l = Math.hypot(dx, dy);
      this.tx[i] = dx / l; this.ty[i] = dy / l; this.nx[i] = -dy / l; this.ny[i] = dx / l;
      this.heading[i] = Math.atan2(dy, dx);
      // curvatura por el círculo de tres puntos
      const ax = x[a], ay = y[a], bx = x[i], by = y[i], cx = x[b], cy = y[b];
      const cross = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const d1 = Math.hypot(bx - ax, by - ay), d2 = Math.hypot(cx - bx, cy - by), d3 = Math.hypot(cx - ax, cy - ay);
      this.kappa[i] = 2 * cross / (d1 * d2 * d3 || 1);
    }
    Object.assign(this, extra);
  }

  wrapS(s) { const L = this.length; s %= L; return s < 0 ? s + L : s; }

  /** Índice del tramo que contiene s (búsqueda binaria). */
  segAt(s) {
    s = this.wrapS(s);
    let lo = 0, hi = this.N - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (this.s[m] <= s) lo = m; else hi = m - 1; }
    return lo;
  }

  /** Interpola un array por longitud de arco. */
  interp(arr, s) {
    s = this.wrapS(s);
    const i = this.segAt(s), j = (i + 1) % this.N;
    const sj = j === 0 ? this.length : this.s[j];
    const t = (s - this.s[i]) / (sj - this.s[i] || 1);
    return arr[i] + t * (arr[j] - arr[i]);
  }

  project(X, Y, hint = -1, out = {}) {
    const N = this.N;
    let best = -1, bestD = Infinity;
    if (hint >= 0) {
      for (let dir = -1; dir <= 1; dir += 2) {
        let j = hint, dj = (this.x[j] - X) ** 2 + (this.y[j] - Y) ** 2;
        for (let k = 0; k < 300; k++) {
          const nj = (j + dir + N) % N;
          const dn = (this.x[nj] - X) ** 2 + (this.y[nj] - Y) ** 2;
          if (dn >= dj) break;
          j = nj; dj = dn;
        }
        if (dj < bestD) { bestD = dj; best = j; }
      }
      if (bestD > 50 * 50) best = -1;
    }
    if (best < 0) {
      for (let i = 0; i < N; i++) {
        const d = (this.x[i] - X) ** 2 + (this.y[i] - Y) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    // refinar al segmento adyacente correcto
    let i = best;
    let dx = X - this.x[i], dy = Y - this.y[i];
    let along = dx * this.tx[i] + dy * this.ty[i];
    if (along < 0) { i = (i - 1 + N) % N; dx = X - this.x[i]; dy = Y - this.y[i]; along = dx * this.tx[i] + dy * this.ty[i]; }
    out.i = i;
    out.s = this.wrapS(this.s[i] + along);
    out.n = dx * this.nx[i] + dy * this.ny[i];
    out.heading = this.heading[i];
    return out;
  }
}

function solveLevel(cx, cy, nx, ny, lim, n, iters, lambda) {
  const N = cx.length;
  const px = new Float64Array(N), py = new Float64Array(N);
  for (let i = 0; i < N; i++) { px[i] = cx[i] + n[i] * nx[i]; py[i] = cy[i] + n[i] * ny[i]; }
  const w = 1.6;
  for (let it = 0; it < iters; it++) {
    for (let i = 0; i < N; i++) {
      const im2 = (i - 2 + N) % N, im1 = (i - 1 + N) % N, ip1 = (i + 1) % N, ip2 = (i + 2) % N;
      // segundas diferencias en i-1, i, i+1
      const d0x = px[im2] - 2 * px[im1] + px[i], d0y = py[im2] - 2 * py[im1] + py[i];
      const d1x = px[im1] - 2 * px[i] + px[ip1], d1y = py[im1] - 2 * py[i] + py[ip1];
      const d2x = px[i] - 2 * px[ip1] + px[ip2], d2y = py[i] - 2 * py[ip1] + py[ip2];
      const Nx = nx[i], Ny = ny[i];
      const gC = (d0x - 2 * d1x + d2x) * Nx + (d0y - 2 * d1y + d2y) * Ny;
      // término de longitud: e_{i-1} = p_i - p_{i-1} (+1), e_i = p_{i+1} - p_i (-1)
      const gL = ((px[i] - px[im1]) - (px[ip1] - px[i])) * Nx + ((py[i] - py[im1]) - (py[ip1] - py[i])) * Ny;
      const dn = -(gC + lambda * gL) / (6 + 2 * lambda);
      let nn = n[i] + w * dn;
      if (nn > lim[i]) nn = lim[i]; else if (nn < -lim[i]) nn = -lim[i];
      const d = nn - n[i];
      n[i] = nn; px[i] += d * Nx; py[i] += d * Ny;
    }
  }
  return n;
}

/**
 * Calcula la trazada ideal sobre un Track.
 * @returns Path con propiedades extra: offset (n respecto al centro), sCentre
 */
export function computeRacingLine(track, { margin = 1.25, spacing = 3, lambda = 0.004 } = {}) {
  const levels = [24, 12, 6, spacing];
  let prev = null; // {sC: Float64Array, n: Float64Array}
  let result = null;
  for (const sp of levels) {
    const step = Math.max(1, Math.round(sp / track.ds));
    const idx = [];
    for (let i = 0; i < track.N; i += step) idx.push(i);
    const N = idx.length;
    const cx = new Float64Array(N), cy = new Float64Array(N), nx = new Float64Array(N), ny = new Float64Array(N);
    const lim = new Float64Array(N), n = new Float64Array(N), sC = new Float64Array(N);
    for (let k = 0; k < N; k++) {
      const i = idx[k];
      cx[k] = track.x[i]; cy[k] = track.y[i]; nx[k] = track.nx[i]; ny[k] = track.ny[i];
      sC[k] = track.s[i];
      lim[k] = track.halfWidth - margin;
      if (prev) {
        // interpolar la solución del nivel anterior
        const f = sC[k] / (prev.sC[1] - prev.sC[0]);
        const a = Math.floor(f) % prev.n.length, b = (a + 1) % prev.n.length, t = f - Math.floor(f);
        n[k] = prev.n[a] + t * (prev.n[b] - prev.n[a]);
      }
    }
    const realSp = step * track.ds;
    const lam = lambda * (realSp / 3) ** 2;
    const iters = sp === levels[0] ? 4000 : sp === spacing ? 600 : 1200;
    solveLevel(cx, cy, nx, ny, lim, n, iters, lam);
    prev = { sC, n };
    if (sp === spacing) {
      const x = new Float64Array(N), y = new Float64Array(N);
      for (let k = 0; k < N; k++) { x[k] = cx[k] + n[k] * nx[k]; y[k] = cy[k] + n[k] * ny[k]; }
      result = new Path(x, y, { offset: n, sCentre: sC });
    }
  }
  return smoothKappa(result);
}

/** Curvatura suavizada (media móvil de 5 puntos) para el perfil de velocidad y el feedforward. */
export function smoothKappa(path) {
  const N = path.N, k = path.kappa, ks = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let j = -2; j <= 2; j++) s += k[(i + j + N) % N];
    ks[i] = s / 5;
  }
  path.kappa = ks;
  return path;
}
