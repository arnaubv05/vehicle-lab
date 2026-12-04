// Método de red de vórtices (VLM) para un ala 3D finita, con efecto suelo por imágenes.
// Ejes: x aguas abajo, y envergadura, z arriba. U∞ = 1 (adimensional).
import { parseNaca, camber } from '../geometry/naca.js';

const DEG = Math.PI / 180;
const FOUR_PI = 4 * Math.PI;

/** Velocidad inducida por un segmento de vórtice A→B (Γ = 1) en P. */
function segment(P, A, B, out) {
  const r1x = P[0] - A[0], r1y = P[1] - A[1], r1z = P[2] - A[2];
  const r2x = P[0] - B[0], r2y = P[1] - B[1], r2z = P[2] - B[2];
  const cx = r1y * r2z - r1z * r2y, cy = r1z * r2x - r1x * r2z, cz = r1x * r2y - r1y * r2x;
  const c2 = cx * cx + cy * cy + cz * cz;
  const r1 = Math.hypot(r1x, r1y, r1z), r2 = Math.hypot(r2x, r2y, r2z);
  if (c2 < 1e-12 || r1 < 1e-9 || r2 < 1e-9) return;
  const r0x = B[0] - A[0], r0y = B[1] - A[1], r0z = B[2] - A[2];
  const k = (r0x * (r1x / r1 - r2x / r2) + r0y * (r1y / r1 - r2y / r2) + r0z * (r1z / r1 - r2z / r2)) / (FOUR_PI * c2);
  out[0] += k * cx; out[1] += k * cy; out[2] += k * cz;
}

/** Línea semi-infinita desde A hacia +x (Γ = 1, sentido A → ∞). */
function semiInfinite(P, A, sign, out) {
  const rx = P[0] - A[0], ry = P[1] - A[1], rz = P[2] - A[2];
  // e = (1,0,0): e × r = (0, −rz, ry)
  const c2 = rz * rz + ry * ry;
  const r = Math.hypot(rx, ry, rz);
  if (c2 < 1e-12) return;
  const k = sign * (1 + rx / r) / (FOUR_PI * c2);
  out[1] += k * -rz; out[2] += k * ry;
}

/** Herradura: ∞ → A → B → ∞ con Γ = 1. */
function horseshoe(P, A, B, out) {
  semiInfinite(P, A, -1, out);
  segment(P, A, B, out);
  semiInfinite(P, B, 1, out);
}

function solveLinear(A, b) {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    const d = M[c][c];
    for (let r = c + 1; r < n; r++) {
      const f = M[r][c] / d;
      if (f === 0) continue;
      for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k];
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

/**
 * @param {object} o
 *  span, chord (raíz), taper, sweep (° en c/4), twist (° en la punta, + = hacia arriba), alpha (°),
 *  naca (línea media), planform 'rect' | 'taper' | 'elliptic', nSpan, nChord,
 *  height (altura del ala sobre el suelo, misma unidad; null = sin suelo), inverted
 */
export function solveVLM(o) {
  const b = o.span, cr = o.chord;
  const planform = o.planform || (o.taper !== undefined && o.taper !== 1 ? 'taper' : 'rect');
  const lam = o.taper ?? 1;
  const nS = o.nSpan || 32, nC = o.nChord || 4;
  const sw = (o.sweep || 0) * DEG;
  const inv = o.inverted ? -1 : 1;
  const alpha = (o.alpha || 0) * DEG * inv;
  const h = o.height == null || !Number.isFinite(o.height) ? null : o.height;
  const z0 = h ?? 0;
  const { m, p } = parseNaca(o.naca || '0012');
  const chordAt = y => {
    const eta = Math.min(1, Math.abs(2 * y / b));
    if (planform === 'elliptic') return cr * Math.sqrt(Math.max(0, 1 - eta * eta));
    if (planform === 'taper') return cr * (1 - (1 - lam) * eta);
    return cr;
  };
  const xLE = y => Math.abs(y) * Math.tan(sw) + cr / 4 - chordAt(y) / 4;
  const ys = [];
  for (let k = 0; k <= nS; k++) ys.push(-b / 2 * Math.cos(Math.PI * k / nS));

  const panels = [];
  for (let k = 0; k < nS; k++) {
    const yA = ys[k], yB = ys[k + 1], ym = 0.5 * (yA + yB);
    const cA = chordAt(yA), cB = chordAt(yB), cm = chordAt(ym);
    const tw = (o.twist || 0) * DEG * Math.abs(2 * ym / b) * inv;
    for (let j = 0; j < nC; j++) {
      const xi0 = j / nC, dxi = 1 / nC;
      const xq = xi0 + 0.25 * dxi, xc = xi0 + 0.75 * dxi;
      const A = [xLE(yA) + xq * cA, yA, z0];
      const B = [xLE(yB) + xq * cB, yB, z0];
      const P = [xLE(ym) + xc * cm, ym, z0];
      const slope = inv * camber(m, p, xc).dyc;
      panels.push({ A, B, P, k, j, dy: yB - yA, slope, alpha: alpha + tw, c: cm, ym });
    }
  }
  const n = panels.length;
  const M = [], rhs = [];
  const v = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const row = new Array(n);
    const Pi = panels[i].P;
    for (let jj = 0; jj < n; jj++) {
      const pj = panels[jj];
      v[0] = v[1] = v[2] = 0;
      horseshoe(Pi, pj.A, pj.B, v);
      let w = v[2];
      if (h != null) {
        v[0] = v[1] = v[2] = 0;
        horseshoe(Pi, [pj.A[0], pj.A[1], -pj.A[2]], [pj.B[0], pj.B[1], -pj.B[2]], v);
        w -= v[2];
      }
      row[jj] = w;
    }
    M.push(row);
    rhs.push(panels[i].slope - panels[i].alpha); // w_ind = U (dz/dx − α_local)
  }
  const G = solveLinear(M, rhs);

  // Fuerzas
  let L = 0, S = 0;
  const strips = [];
  for (let k = 0; k < nS; k++) {
    const yA = ys[k], yB = ys[k + 1];
    let g = 0;
    for (let j = 0; j < nC; j++) g += G[k * nC + j];
    const ym = 0.5 * (yA + yB), c = chordAt(ym), dy = yB - yA;
    L += g * dy; S += c * dy;
    strips.push({ y: ym, dy, c, gamma: g, ccl: 2 * g, cl: c > 1e-9 ? 2 * g / c : 0 });
  }
  const CL = 2 * L / S;
  const AR = b * b / S;
  // Resistencia inducida en el plano de Trefftz. La circulación por franjas se ajusta a una serie
  // de Glauert Γ(θ) = 2b Σ A_n sin(nθ) (y = −b/2·cosθ): la parte propia es exacta,
  // CDi = π·AR·Σ n·A_n², y la de las imágenes (suelo) se integra numéricamente.
  const NM = Math.min(nS - 1, 31);
  const th = strips.map((_, k) => Math.PI * (k + 0.5) / nS);
  const NtN = Array.from({ length: NM }, () => new Array(NM).fill(0)), Ntb = new Array(NM).fill(0);
  strips.forEach((s, k) => {
    const row = [];
    for (let q = 1; q <= NM; q++) row.push(2 * b * Math.sin(q * th[k]));
    for (let i = 0; i < NM; i++) { Ntb[i] += row[i] * s.gamma; for (let j = 0; j < NM; j++) NtN[i][j] += row[i] * row[j]; }
  });
  for (let i = 0; i < NM; i++) NtN[i][i] += 1e-12;
  const An = solveLinear(NtN, Ntb);
  let CDi = 0;
  for (let q = 1; q <= NM; q++) CDi += q * An[q - 1] ** 2;
  CDi *= Math.PI * AR;
  if (h != null) {
    const NQ = 400;
    const gam = t => { let s = 0; for (let q = 1; q <= NM; q++) s += An[q - 1] * Math.sin(q * t); return 2 * b * s; };
    // dΓ/dy = (dΓ/dθ)/(dy/dθ) → integramos en θ: dΓ/dy·dy = dΓ/dθ·dθ
    const dgam = t => { let s = 0; for (let q = 1; q <= NM; q++) s += q * An[q - 1] * Math.cos(q * t); return 2 * b * s; };
    const pts = [];
    for (let k = 0; k < NQ; k++) { const t = Math.PI * (k + 0.5) / NQ; pts.push({ t, y: -b / 2 * Math.cos(t), dy: b / 2 * Math.sin(t) * Math.PI / NQ, g: gam(t), dg: dgam(t) * Math.PI / NQ }); }
    let Dimg = 0;
    const dz = 2 * z0;
    for (const P of pts) {
      let w = 0;
      for (const Q of pts) { const d = P.y - Q.y; w += Q.dg * d / (2 * Math.PI * (d * d + dz * dz)); }
      Dimg += -0.5 * P.g * w * P.dy;
    }
    CDi += 2 * Dimg / S;
  }
  const e = CDi > 1e-12 ? CL * CL / (Math.PI * AR * CDi) : NaN;
  // carga elíptica de referencia con el mismo CL
  for (const s of strips) s.ell = 4 * CL * S / (Math.PI * b) * Math.sqrt(Math.max(0, 1 - (2 * s.y / b) ** 2));
  return { CL, CDi, e, AR, S, strips, panels, G, span: b };
}
