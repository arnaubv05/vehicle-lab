// Spline Catmull-Rom centrípeta (α = 0.5) cerrada y reparametrización por longitud de arco.

export class ClosedCatmullRom {
  constructor(points, alpha = 0.5) {
    this.P = points;
    this.alpha = alpha;
    this.n = points.length;
  }

  /** Punto en el segmento seg (entre P[seg] y P[seg+1]) con parámetro u ∈ [0,1]. */
  point(seg, u, out = {}) {
    const n = this.n, P = this.P;
    const p0 = P[(seg - 1 + n) % n], p1 = P[seg % n], p2 = P[(seg + 1) % n], p3 = P[(seg + 2) % n];
    const a = this.alpha;
    const d = (p, q) => Math.pow(Math.hypot(q.x - p.x, q.y - p.y), a) || 1e-6;
    const t0 = 0, t1 = t0 + d(p0, p1), t2 = t1 + d(p1, p2), t3 = t2 + d(p2, p3);
    const t = t1 + u * (t2 - t1);
    const lerp = (p, q, ta, tb) => {
      const w1 = (tb - t) / (tb - ta), w2 = (t - ta) / (tb - ta);
      return { x: w1 * p.x + w2 * q.x, y: w1 * p.y + w2 * q.y };
    };
    const A1 = lerp(p0, p1, t0, t1), A2 = lerp(p1, p2, t1, t2), A3 = lerp(p2, p3, t2, t3);
    const B1 = lerp(A1, A2, t0, t2), B2 = lerp(A2, A3, t1, t3);
    const C = lerp(B1, B2, t1, t2);
    out.x = C.x; out.y = C.y;
    return out;
  }

  /** Muestreo uniforme en longitud de arco con paso ds. Devuelve {x[], y[], length}. */
  sampleUniform(ds, sub = 40) {
    const dense = [];
    for (let s = 0; s < this.n; s++) for (let k = 0; k < sub; k++) dense.push(this.point(s, k / sub));
    dense.push({ ...dense[0] });
    const cum = [0];
    for (let i = 1; i < dense.length; i++) cum.push(cum[i - 1] + Math.hypot(dense[i].x - dense[i - 1].x, dense[i].y - dense[i - 1].y));
    const length = cum[cum.length - 1];
    const N = Math.round(length / ds);
    const step = length / N;
    const xs = new Float64Array(N), ys = new Float64Array(N);
    let j = 0;
    for (let i = 0; i < N; i++) {
      const s = i * step;
      while (cum[j + 1] < s) j++;
      const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1);
      xs[i] = dense[j].x + f * (dense[j + 1].x - dense[j].x);
      ys[i] = dense[j].y + f * (dense[j + 1].y - dense[j].y);
    }
    return { x: xs, y: ys, length, ds: step, N };
  }
}

/** Remuestrea una polilínea cerrada a puntos equiespaciados (para usarlos como puntos de control). */
export function resampleClosedPolyline(pts, spacing) {
  const P = [...pts, pts[0]];
  const cum = [0];
  for (let i = 1; i < P.length; i++) cum.push(cum[i - 1] + Math.hypot(P[i].x - P[i - 1].x, P[i].y - P[i - 1].y));
  const L = cum[cum.length - 1];
  const N = Math.max(8, Math.round(L / spacing));
  const out = [];
  let j = 0;
  for (let i = 0; i < N; i++) {
    const s = (i * L) / N;
    while (cum[j + 1] < s) j++;
    const f = (s - cum[j]) / (cum[j + 1] - cum[j] || 1);
    out.push({ x: P[j].x + f * (P[j + 1].x - P[j].x), y: P[j].y + f * (P[j + 1].y - P[j].y) });
  }
  return out;
}

/** Media móvil circular. */
export function smoothCircular(arr, half) {
  const n = arr.length, out = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (let k = -half; k <= half; k++) s += arr[(i + k + n) % n];
    out[i] = s / (2 * half + 1);
  }
  return out;
}
