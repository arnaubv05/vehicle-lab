// Solver LBM D2Q9 de referencia en CPU. Mismo esquema que el de GPU (shaders.js):
// paso fusionado "pull", BGK regularizado + Smagorinsky, bounce-back a media celda con
// velocidad de pared, entrada/campo libre por equilibrio, salida a presión constante (ρ = 1)
// con extrapolación de velocidad y de la parte de no-equilibrio, capa esponja.
// El núcleo está desenrollado a mano para ser rápido en V8.
import { CX, CY, W, CELL } from './d2q9.js';

const SQRT2 = Math.SQRT2;
const W0 = 4 / 9, W1 = 1 / 9, W5 = 1 / 36, T = 1 / 3;

export class LBMCPU {
  /**
   * @param {object} o
   * @param {number} o.nx, o.ny       tamaño de la malla
   * @param {Float32Array} o.mask      nx*ny*4: [tipo, ux_pared/U, uy_pared/U, esponja 0..1]
   * @param {number} o.tau0            tiempo de relajación molecular
   * @param {number} o.uIn             velocidad de entrada (unidades de red)
   * @param {number} [o.cs]            constante de Smagorinsky (0 = sin LES)
   * @param {number} [o.tauSponge]     τ extra en la capa esponja
   * @param {boolean} [o.periodicX], [o.periodicY]
   * @param {number} [o.u0]            velocidad inicial del fluido como fracción de uIn (1 por defecto)
   */
  constructor(o) {
    this.nx = o.nx; this.ny = o.ny; this.N = o.nx * o.ny;
    this.mask = o.mask;
    this.tau0 = o.tau0; this.uIn = o.uIn; this.cs = o.cs ?? 0; this.tauSponge = o.tauSponge ?? 0;
    this.periodicX = !!o.periodicX; this.periodicY = !!o.periodicY;
    this.f = new Float64Array(9 * this.N);
    this.g = new Float64Array(9 * this.N);
    this.rho = new Float64Array(this.N);
    this.ux = new Float64Array(this.N);
    this.uy = new Float64Array(this.N);
    this.steps = 0;
    this.prepare();
    this.init(o.u0 ?? 1);
  }

  init(u0 = 1) {
    const { N, mask, f } = this;
    for (let c = 0; c < N; c++) {
      const t = mask[4 * c];
      let ux = 0, uy = 0;
      if (t === CELL.FLUID || t === CELL.OUTLET) { ux = u0 * this.uIn; }
      else if (t === CELL.DIRICHLET) { ux = mask[4 * c + 1] * this.uIn; uy = mask[4 * c + 2] * this.uIn; }
      for (let i = 0; i < 9; i++) f[i * N + c] = feq(i, 1, ux, uy);
      this.rho[c] = 1; this.ux[c] = ux; this.uy[c] = uy;
    }
    this.steps = 0;
  }

  /** Índice de la celda origen (x − cx, y − cy) o −1 si queda fuera (no periódico). */
  src(x, y, i) {
    let sx = x - CX[i], sy = y - CY[i];
    if (sx < 0 || sx >= this.nx) { if (!this.periodicX) return -1; sx = (sx + this.nx) % this.nx; }
    if (sy < 0 || sy >= this.ny) { if (!this.periodicY) return -1; sy = (sy + this.ny) % this.ny; }
    return sy * this.nx + sx;
  }

  /** Tablas: tipo, sólido, velocidad de pared, esponja y celda origen por dirección. Llamar si cambia la máscara. */
  prepare() {
    const { nx, ny, N, mask } = this;
    this.typ = new Uint8Array(N);
    this.solid = new Uint8Array(N);
    this.wx = new Float64Array(N); this.wy = new Float64Array(N); this.sp = new Float64Array(N);
    for (let c = 0; c < N; c++) {
      const t = mask[4 * c];
      this.typ[c] = t;
      this.solid[c] = t === CELL.BODY || t === CELL.WALL || t === CELL.BODY2 ? 1 : 0;
      this.wx[c] = mask[4 * c + 1]; this.wy[c] = mask[4 * c + 2]; this.sp[c] = mask[4 * c + 3];
    }
    this.S = [null];
    for (let i = 1; i < 9; i++) {
      const a = new Int32Array(N);
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) a[y * nx + x] = this.src(x, y, i);
      this.S.push(a);
    }
  }

  step(n = 1) {
    const { N, typ, solid, wx, wy, sp, cs, tau0, tauSponge, rho: R, ux: UX, uy: UY } = this;
    const [, S1, S2, S3, S4, S5, S6, S7, S8] = this.S;
    const u6a = 6 * W1 * this.uIn, u6d = 6 * W5 * this.uIn;
    const N2 = 2 * N, N3 = 3 * N, N4 = 4 * N, N5 = 5 * N, N6 = 6 * N, N7 = 7 * N, N8 = 8 * N;
    const ksm = 18 * SQRT2 * cs * cs;
    for (let k = 0; k < n; k++) {
      const f = this.f, g = this.g;
      for (let out = 0; out < N; out++) {
        let c = out, t = typ[c];
        const outlet = t === CELL.OUTLET;
        if (outlet) { c = out - 1; t = typ[c]; }
        if (solid[c]) {
          g[out] = W0; g[N + out] = W1; g[N2 + out] = W1; g[N3 + out] = W1; g[N4 + out] = W1;
          g[N5 + out] = W5; g[N6 + out] = W5; g[N7 + out] = W5; g[N8 + out] = W5;
          R[out] = 1; UX[out] = 0; UY[out] = 0;
          continue;
        }
        if (t === CELL.DIRICHLET) {
          const vx = wx[c] * this.uIn, vy = wy[c] * this.uIn + (this.kick || 0);
          for (let i = 0; i < 9; i++) g[i * N + out] = feq(i, 1, vx, vy);
          R[out] = 1; UX[out] = vx; UY[out] = vy;
          continue;
        }
        // Streaming "pull" con bounce-back (la población que llegaría desde un sólido es la opuesta propia)
        const o1 = f[N + c], o2 = f[N2 + c], o3 = f[N3 + c], o4 = f[N4 + c];
        const o5 = f[N5 + c], o6 = f[N6 + c], o7 = f[N7 + c], o8 = f[N8 + c];
        const a0 = f[c];
        let s, a1, a2, a3, a4, a5, a6, a7, a8;
        s = S1[c]; a1 = s < 0 ? o3 : solid[s] ? o3 + u6a * wx[s] : f[N + s];
        s = S2[c]; a2 = s < 0 ? o4 : solid[s] ? o4 + u6a * wy[s] : f[N2 + s];
        s = S3[c]; a3 = s < 0 ? o1 : solid[s] ? o1 - u6a * wx[s] : f[N3 + s];
        s = S4[c]; a4 = s < 0 ? o2 : solid[s] ? o2 - u6a * wy[s] : f[N4 + s];
        s = S5[c]; a5 = s < 0 ? o7 : solid[s] ? o7 + u6d * (wx[s] + wy[s]) : f[N5 + s];
        s = S6[c]; a6 = s < 0 ? o8 : solid[s] ? o8 + u6d * (wy[s] - wx[s]) : f[N6 + s];
        s = S7[c]; a7 = s < 0 ? o5 : solid[s] ? o5 - u6d * (wx[s] + wy[s]) : f[N7 + s];
        s = S8[c]; a8 = s < 0 ? o6 : solid[s] ? o6 + u6d * (wx[s] - wy[s]) : f[N8 + s];
        // Momentos
        const rho = a0 + a1 + a2 + a3 + a4 + a5 + a6 + a7 + a8;
        const ux = (a1 - a3 + a5 - a6 - a7 + a8) / rho;
        const uy = (a2 - a4 + a5 + a6 - a7 - a8) / rho;
        const pxx = a1 + a3 + a5 + a6 + a7 + a8 - rho * (ux * ux + T);
        const pyy = a2 + a4 + a5 + a6 + a7 + a8 - rho * (uy * uy + T);
        const pxy = a5 - a6 + a7 - a8 - rho * ux * uy;
        const t0 = tau0 + sp[c] * tauSponge;
        let tau = t0;
        if (ksm > 0) tau = 0.5 * (t0 + Math.sqrt(t0 * t0 + ksm * Math.sqrt(pxx * pxx + pyy * pyy + 2 * pxy * pxy) / rho));
        const om = (1 - 1 / tau) * 4.5;
        // Equilibrio + no-equilibrio regularizado
        const usq = 1.5 * (ux * ux + uy * uy);
        const qa = 2 * T * pxx - T * pyy, qb = 2 * T * pyy - T * pxx, qd = 2 * T * (pxx + pyy);
        const r0 = W0 * rho, r1 = W1 * rho, r5 = W5 * rho;
        const e5 = ux + uy, e6 = uy - ux;
        let b0 = r0 * (1 - usq) + om * W0 * (-T * (pxx + pyy));
        let b1 = r1 * (1 + 3 * ux + 4.5 * ux * ux - usq) + om * W1 * qa;
        let b3 = r1 * (1 - 3 * ux + 4.5 * ux * ux - usq) + om * W1 * qa;
        let b2 = r1 * (1 + 3 * uy + 4.5 * uy * uy - usq) + om * W1 * qb;
        let b4 = r1 * (1 - 3 * uy + 4.5 * uy * uy - usq) + om * W1 * qb;
        let b5 = r5 * (1 + 3 * e5 + 4.5 * e5 * e5 - usq) + om * W5 * (qd + 2 * pxy);
        let b7 = r5 * (1 - 3 * e5 + 4.5 * e5 * e5 - usq) + om * W5 * (qd + 2 * pxy);
        let b6 = r5 * (1 + 3 * e6 + 4.5 * e6 * e6 - usq) + om * W5 * (qd - 2 * pxy);
        let b8 = r5 * (1 - 3 * e6 + 4.5 * e6 * e6 - usq) + om * W5 * (qd - 2 * pxy);
        let rOut = rho;
        if (outlet) {
          // salida a presión constante: f ← f + (1 − ρ)·feq(1, u)
          const d = 1 - rho, u15 = 1 - usq;
          b0 += d * W0 * u15;
          b1 += d * W1 * (u15 + 3 * ux + 4.5 * ux * ux); b3 += d * W1 * (u15 - 3 * ux + 4.5 * ux * ux);
          b2 += d * W1 * (u15 + 3 * uy + 4.5 * uy * uy); b4 += d * W1 * (u15 - 3 * uy + 4.5 * uy * uy);
          b5 += d * W5 * (u15 + 3 * e5 + 4.5 * e5 * e5); b7 += d * W5 * (u15 - 3 * e5 + 4.5 * e5 * e5);
          b6 += d * W5 * (u15 + 3 * e6 + 4.5 * e6 * e6); b8 += d * W5 * (u15 - 3 * e6 + 4.5 * e6 * e6);
          rOut = 1;
        }
        g[out] = b0; g[N + out] = b1; g[N2 + out] = b2; g[N3 + out] = b3; g[N4 + out] = b4;
        g[N5 + out] = b5; g[N6 + out] = b6; g[N7 + out] = b7; g[N8 + out] = b8;
        R[out] = rOut; UX[out] = ux; UY[out] = uy;
      }
      this.f = g; this.g = f;
      this.steps++;
    }
  }

  /**
   * Fuerza sobre los cuerpos (tipos BODY y BODY2) por intercambio de momento, unidades de red por
   * unidad de profundidad. Momento respecto a (xr, yr), positivo antihorario.
   */
  force(xr = 0, yr = 0) {
    const { nx, ny, N, f, mask, uIn } = this;
    let fx = 0, fy = 0, mz = 0, fy2 = 0;
    for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
      const c = y * nx + x;
      if (mask[4 * c] !== CELL.FLUID) continue;
      for (let i = 1; i < 9; i++) {
        const bx = x + CX[i], by = y + CY[i];
        if (bx < 0 || bx >= nx || by < 0 || by >= ny) continue;
        const b = by * nx + bx, bt = mask[4 * b];
        if (bt !== CELL.BODY && bt !== CELL.BODY2) continue;
        const wxx = mask[4 * b + 1] * uIn, wyy = mask[4 * b + 2] * uIn;
        const m = 2 * f[i * N + c] - 6 * W[i] * (CX[i] * wxx + CY[i] * wyy);
        const lx = m * CX[i], ly = m * CY[i];
        fx += lx; fy += ly;
        if (bt === CELL.BODY2) fy2 += ly;
        const rx = x + 0.5 * CX[i] - xr, ry = y + 0.5 * CY[i] - yr;
        mz += rx * ly - ry * lx;
      }
    }
    return { fx, fy, mz, fy2 };
  }

  mass() {
    let m = 0;
    const { N, f, mask } = this;
    for (let c = 0; c < N; c++) {
      if (mask[4 * c] !== CELL.FLUID) continue;
      for (let i = 0; i < 9; i++) m += f[i * N + c];
    }
    return m;
  }

  /** ρ, ux, uy en (x, y) con interpolación bilineal (coordenadas de celda). */
  macroAt(x, y) {
    const { nx, ny } = this;
    const x0 = Math.max(0, Math.min(nx - 2, Math.floor(x))), y0 = Math.max(0, Math.min(ny - 2, Math.floor(y)));
    const tx = x - x0, ty = y - y0;
    const at = (a, i, j) => a[(y0 + j) * nx + x0 + i];
    const bl = a => (1 - tx) * (1 - ty) * at(a, 0, 0) + tx * (1 - ty) * at(a, 1, 0) + (1 - tx) * ty * at(a, 0, 1) + tx * ty * at(a, 1, 1);
    return { rho: bl(this.rho), ux: bl(this.ux), uy: bl(this.uy) };
  }
}

export function feq(i, rho, ux, uy) {
  const cu = CX[i] * ux + CY[i] * uy;
  return W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * (ux * ux + uy * uy));
}
