// Solver 3D de referencia en CPU (D3Q19). Mismo esquema, paso a paso, que el de la GPU (gpu3d.js):
//   · arrastre «pull» fusionado con la colisión; BGK regularizado + LES de Smagorinsky
//   · celdas sólidas: rebote a media celda (se acumula la fuerza por intercambio de momento)
//   · suelo (z = −½): deslizante, fijo o móvil (rebote con velocidad de pared)
//   · laterales (y) y techo (z): reflexión especular (pared deslizante; en y = 0 hace de plano de simetría)
//   · entrada (x = 0): equilibrio a uIn; salida (x = nx−1): copia de la celda x−1 y presión constante; esponja
// Sirve para validar la GPU y para los tests en Node (mallas pequeñas).

import { Q, CX, CY, CZ, W, OPP, MX, MY, MZ, FLAG, GROUND, feq3 } from './d3q19.js';

const SQRT2 = Math.SQRT2;

export class LBM3DCPU {
  constructor(nx, ny, nz, o = {}) {
    this.nx = nx; this.ny = ny; this.nz = nz; this.N = nx * ny * nz;
    this.flags = o.flags || new Uint8Array(this.N);
    this.tau0 = o.tau0 ?? 0.6; this.cs = o.cs ?? 0; this.uIn = o.uIn ?? 0.05; this.uGround = o.uGround ?? 0;
    this.groundMode = o.groundMode ?? GROUND.SLIP; this.tauSponge = o.tauSponge ?? 0; this.spongeStart = o.spongeStart ?? nx;
    this.periodicX = !!o.periodicX;    // solo para pruebas (flujos homogéneos en x)
    this.groundDamp = o.groundDamp ?? 0.105;
    this.f = new Float64Array(Q * this.N); this.g = new Float64Array(Q * this.N);
    this.bins = new Float64Array(4 * nx);
    this.steps = 0;
  }

  init(u0 = this.uIn) {
    const { N, f, flags } = this;
    for (let c = 0; c < N; c++) {
      const u = flags[c] === FLAG.SOLID ? 0 : u0;
      for (let q = 0; q < Q; q++) f[q * N + c] = feq3(q, 1, u, 0, 0);
    }
    this.steps = 0;
  }

  idx(x, y, z) { return x + this.nx * (y + this.ny * z); }

  /** Avanza n pasos. measure: acumula las fuerzas del último paso en this.bins (por columna x). */
  step(n = 1, measure = false) {
    const { nx, ny, nz, N, flags } = this;
    const ksm = 18 * SQRT2 * this.cs * this.cs;
    const fl = new Float64Array(Q);
    for (let s = 0; s < n; s++) {
      const fin = this.f, fout = this.g;
      const meas = measure && s === n - 1;
      if (meas) this.bins.fill(0);
      for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const out = x + nx * (y + ny * z);
        const t = flags[out];
        if (t === FLAG.SOLID) { for (let q = 0; q < Q; q++) fout[q * N + out] = W[q]; continue; }
        if (t === FLAG.INLET) { for (let q = 0; q < Q; q++) fout[q * N + out] = feq3(q, 1, this.uIn, 0, 0); continue; }
        const outlet = t === FLAG.OUTLET;
        const cx = outlet ? x - 1 : x;
        const c = cx + nx * (y + ny * z);
        let fxs = 0, fys = 0, fzs = 0;
        for (let q = 0; q < Q; q++) {
          let sx = cx - CX[q], sy = y - CY[q], sz = z - CZ[q], qq = q;
          if (sz < 0) {
            if (this.groundMode === GROUND.SLIP) { sz = z; qq = MZ[qq]; }
            else { fl[q] = fin[OPP[q] * N + c] + 6 * W[q] * CX[q] * (this.groundMode === GROUND.MOVING ? this.uGround : 0); continue; }
          } else if (sz >= nz) { sz = z; qq = MZ[qq]; }
          if (sy < 0 || sy >= ny) { sy = y; qq = MY[qq]; }
          if (sx < 0 || sx >= nx) {                              // solo si los extremos no son entrada/salida (pruebas)
            if (this.periodicX) sx = (sx + nx) % nx; else { sx = cx; qq = MX[qq]; }
          }
          const src = sx + nx * (sy + ny * sz);
          if (flags[src] === FLAG.SOLID) {
            const fo = fin[OPP[q] * N + c];
            fl[q] = fo;
            // intercambio de momento sin la presión de referencia (ρ0 = 1): mismo total, reparto por columnas limpio
            if (meas && !outlet) { const g = fo - W[q]; fxs -= 2 * CX[q] * g; fys -= 2 * CY[q] * g; fzs -= 2 * CZ[q] * g; }
          } else fl[q] = fin[qq * N + src];
        }
        if (meas && (fxs || fys || fzs)) { const b = 4 * x; this.bins[b] += fxs; this.bins[b + 1] += fys; this.bins[b + 2] += fzs; this.bins[b + 3] += fxs * (z + 0.5); }
        // momentos
        let rho = 0, mx = 0, my = 0, mz = 0;
        for (let q = 0; q < Q; q++) { const v = fl[q]; rho += v; mx += CX[q] * v; my += CY[q] * v; mz += CZ[q] * v; }
        const ux = mx / rho, uy = my / rho, uz = mz / rho;
        let pxx = 0, pyy = 0, pzz = 0, pxy = 0, pxz = 0, pyz = 0;
        for (let q = 0; q < Q; q++) {
          const v = fl[q], a = CX[q], b = CY[q], d = CZ[q];
          pxx += a * a * v; pyy += b * b * v; pzz += d * d * v; pxy += a * b * v; pxz += a * d * v; pyz += b * d * v;
        }
        pxx -= rho * (ux * ux + 1 / 3); pyy -= rho * (uy * uy + 1 / 3); pzz -= rho * (uz * uz + 1 / 3);
        pxy -= rho * ux * uy; pxz -= rho * ux * uz; pyz -= rho * uy * uz;
        let t0 = this.tau0;
        if (cx >= this.spongeStart) { const u = (cx - this.spongeStart) / Math.max(1, nx - 1 - this.spongeStart); t0 += this.tauSponge * u * u; }
        // el rebote con pared móvil es inestable con τ cerca de ½: 3 capas con algo más de viscosidad sobre el suelo
        if (this.groundMode === GROUND.MOVING && z < 3) t0 += this.groundDamp * (1 - z / 3);
        let tau = t0;
        if (ksm > 0) tau = 0.5 * (t0 + Math.sqrt(t0 * t0 + ksm * Math.sqrt(pxx * pxx + pyy * pyy + pzz * pzz + 2 * (pxy * pxy + pxz * pxz + pyz * pyz)) / rho));
        const om = (1 - 1 / tau) * 4.5;
        const usq = ux * ux + uy * uy + uz * uz;
        const d = outlet ? 1 - rho : 0;
        for (let q = 0; q < Q; q++) {
          const a = CX[q], b = CY[q], e = CZ[q];
          const cu = a * ux + b * uy + e * uz;
          const qpi = (a * a - 1 / 3) * pxx + (b * b - 1 / 3) * pyy + (e * e - 1 / 3) * pzz + 2 * (a * b * pxy + a * e * pxz + b * e * pyz);
          const base = 1 + 3 * cu + 4.5 * cu * cu - 1.5 * usq;
          // salida a presión constante: f ← f + (1 − ρ)·feq(1, u)
          fout[q * N + out] = W[q] * (rho * base + om * qpi + d * base);
        }
      }
      this.f = fout; this.g = fin;
      this.steps++;
    }
  }

  /** Densidad y velocidad en una celda. */
  macro(x, y, z) {
    const c = this.idx(x, y, z), { N, f } = this;
    let rho = 0, mx = 0, my = 0, mz = 0;
    for (let q = 0; q < Q; q++) { const v = f[q * N + c]; rho += v; mx += CX[q] * v; my += CY[q] * v; mz += CZ[q] * v; }
    return [rho, mx / rho, my / rho, mz / rho];
  }

  mass() { let m = 0; for (let c = 0; c < this.N; c++) if (this.flags[c] !== FLAG.SOLID) for (let q = 0; q < Q; q++) m += this.f[q * this.N + c]; return m; }

  /** Fuerza total sobre los sólidos (de los bins del último paso medido). */
  force() { let fx = 0, fy = 0, fz = 0; for (let i = 0; i < this.nx; i++) { fx += this.bins[4 * i]; fy += this.bins[4 * i + 1]; fz += this.bins[4 * i + 2]; } return [fx, fy, fz]; }
}
