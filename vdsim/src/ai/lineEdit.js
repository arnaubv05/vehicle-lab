// Trazada editada a mano: puntos de control sobre la trazada óptima.
//
// Cada punto de control k fija la distancia lateral n_k (respecto a la línea central) en la posición s_k
// y tiene un radio de influencia R_k. La corrección respecto a la trazada óptima es
//     Δn(s) = Σ_k a_k · φ(|s − s_k| / R_k),   φ(r) = (1 − r)⁶ (35r² + 18r + 3) / 3   (Wendland C4)
// con los a_k resueltos para que la trazada pase EXACTAMENTE por cada punto (Δn(s_j) = n_j − n_opt(s_j)).
// φ es C4: la curvatura añadida es continua y también su derivada (sin esquinas ni tirones de volante),
// y vale 0 fuera del radio (fuera de él la trazada no cambia nada).
// Los puntos solo se mueven en lateral, así que su posición a lo largo de la pista nunca se desplaza.

import { Path, smoothKappa } from './racingline.js';
import { lineIndexAtCentre } from './driverPlan.js';

export const HANDLE_R = { min: 15, max: 150, def: 40 };
export const MIN_HANDLE_GAP = 4;            // m entre puntos de control (sistema bien condicionado)

export function wendland(r) {
  if (r >= 1) return 0;
  const a = 1 - r, a2 = a * a;
  return a2 * a2 * a2 * (35 * r * r + 18 * r + 3) / 3;
}

const cdist = (a, b, L) => { const d = Math.abs(a - b) % L; return d > L / 2 ? L - d : d; };

/** Distancia lateral máxima permitida al centro del coche (más allá ya no tiene sentido como trazada). */
export const maxOffset = track => track.halfWidth + 2.5;

/** Distancia lateral de la trazada óptima en la posición s de la línea central (interpolada). */
export function baseOffsetAt(baseLine, s, L) {
  const i = lineIndexAtCentre(baseLine, s, L), j = (i + 1) % baseLine.N;
  const s0 = baseLine.sCentre[i];
  let s1 = baseLine.sCentre[j]; if (j === 0) s1 += L;
  let ss = ((s % L) + L) % L; if (ss < s0) ss += L;
  const t = Math.min(1, Math.max(0, (ss - s0) / (s1 - s0 || 1)));
  return baseLine.offset[i] + t * (baseLine.offset[j] - baseLine.offset[i]);
}

function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    if (Math.abs(M[c][c]) < 1e-12) M[c][c] = 1e-12;
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / M[c][c];
      if (f) for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let s = M[r][n];
    for (let k = r + 1; k < n; k++) s -= M[r][k] * x[k];
    x[r] = s / M[r][r];
  }
  return x;
}

/** Coeficientes a_k de la corrección para que la trazada pase por cada punto de control. */
export function handleCoefficients(handles, baseLine, L) {
  const K = handles.length;
  const A = handles.map(hj => handles.map(hk => wendland(cdist(hj.s, hk.s, L) / hk.R)));
  const d = handles.map(h => h.n - baseOffsetAt(baseLine, h.s, L));
  return solve(A, d);
}

export function deltaAt(s, handles, coef, L) {
  let d = 0;
  for (let k = 0; k < handles.length; k++) d += coef[k] * wendland(cdist(s, handles[k].s, L) / handles[k].R);
  return d;
}

/**
 * Trazada con los puntos de control aplicados. Sin puntos devuelve la trazada óptima tal cual.
 * @returns Path con offset, sCentre, handles y base (la trazada óptima de referencia)
 */
export function buildEditedLine(track, baseLine, handles) {
  if (!handles || !handles.length) return baseLine;
  const L = track.length, N = baseLine.N, lim = maxOffset(track);
  const H = handles.map(h => ({ s: h.s, n: Math.max(-lim, Math.min(lim, h.n)), R: h.R }));
  const coef = handleCoefficients(H, baseLine, L);
  const x = new Float64Array(N), y = new Float64Array(N), n = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const sC = baseLine.sCentre[i];
    const ti = Math.round(sC / track.ds) % track.N;
    let ni = baseLine.offset[i] + deltaAt(sC, H, coef, L);
    if (ni > lim) ni = lim; else if (ni < -lim) ni = -lim;
    n[i] = ni;
    x[i] = track.x[ti] + ni * track.nx[ti];
    y[i] = track.y[ti] + ni * track.ny[ti];
  }
  const path = new Path(x, y, { offset: n, sCentre: Float64Array.from(baseLine.sCentre), handles: H, base: baseLine });
  return smoothKappa(path);
}

/** Posición más cercana (en s de la línea central) de la trazada a un punto del mundo, y su índice. */
export function nearestOnLine(line, X, Y, hint = -1) {
  const pr = line.project(X, Y, hint, {});
  const i = pr.i;
  return { i, sCentre: line.sCentre[i], dist: Math.hypot(X - line.x[i], Y - line.y[i]) };
}
