// CFD 3D del modelo importado: dominio y voxelizado, solver D3Q19 en la GPU (WebGPU), fuerzas y coeficientes,
// reparto delante/detrás, distribución de fuerzas a lo largo del coche y datos para la visualización
// (presión en la superficie, planos de corte del campo y líneas de corriente).

import { openWebGPU, LBM3DGPU } from './lbm3d/gpu3d.js';
import { domainFor, voxelize } from './geometry/voxelize.js';
import { GROUND, Q } from './lbm3d/d3q19.js';
import { latticeParams } from './lbm/units.js';

export const GRID3 = {
  fast: { label: 'Rápida · 64 celdas a lo largo', cellsPerL: 64 },
  mid: { label: 'Media · 96 celdas a lo largo', cellsPerL: 96 },
  fine: { label: 'Fina · 128 celdas a lo largo', cellsPerL: 128 },
};
const SETTLE_L = 3.0, RAMP_L = 1.0;        // transitorio y rampa en longitudes del modelo recorridas por el aire

export class Sim3D {
  constructor() { this.state = 'idle'; this.dev = null; this.lbm = null; this.msg = ''; }

  /**
   * Prepara y arranca la simulación.
   * @param o { grid, sym, ground ('moving'|'fixed'|'none'), U, ReSim, Ulat, cs, axleF, axleR }
   */
  async start(model, o) {
    this.stop();
    this.state = 'starting'; this.msg = 'Abriendo WebGPU…';
    try { if (!this.dev) this.dev = await openWebGPU(); }
    catch (e) { this.state = 'error'; this.msg = 'El CFD 3D necesita WebGPU: ' + (e.message || e); throw new Error(this.msg); }
    const cellsPerL = GRID3[o.grid].cellsPerL;
    const dom = domainFor(model, { cellsPerL, sym: o.sym });
    const fBytes = Q * dom.N * 4;
    if (fBytes > this.dev.maxBuffer) { this.state = 'error'; this.msg = `La malla «${GRID3[o.grid].label}» necesita ${(fBytes / 2 ** 20).toFixed(0)} MB por buffer y esta GPU admite ${(this.dev.maxBuffer / 2 ** 20).toFixed(0)} MB: elige una malla más gruesa o la media maqueta.`; throw new Error(this.msg); }
    this.msg = 'Convirtiendo el modelo en celdas…';
    const vox = voxelize(model, dom);
    if (!vox.solid) { this.state = 'error'; this.msg = 'El modelo no ocupa ninguna celda (¿unidades u orientación mal?)'; throw new Error(this.msg); }
    // estabilidad: τ ≥ 0,505 (más cerca de ½ el esquema deriva en 3D con suelo móvil, medido con el túnel vacío)
    const ReMax = this.reMax(cellsPerL, o.Ulat);
    this.reClamped = o.ReSim > ReMax ? ReMax : null;
    const lp = latticeParams({ Uphys: o.U, Lphys: model.dims.length, Lcells: cellsPerL, Ulat: o.Ulat, ReSim: Math.min(o.ReSim, ReMax) });
    lp.cs = lp.ReSim > 400 ? (o.cs || 0.1) : 0;
    const lbm = new LBM3DGPU(this.dev.device, dom.nx, dom.ny, dom.nz);
    lbm.setFlags(vox.flags);
    this.groundMode = o.ground === 'moving' ? GROUND.MOVING : o.ground === 'fixed' ? GROUND.FIXED : GROUND.SLIP;
    lbm.setParams({ tau0: lp.tau0, cs: lp.cs, uIn: 0, uGround: 0, groundMode: this.groundMode, spongeStart: dom.nx - Math.round(0.12 * dom.nx), tauSponge: 0.35 });
    lbm.init(0);
    Object.assign(this, { model, o, dom, vox, lp, lbm, cellsPerL });
    this.mult = o.sym ? 2 : 1;
    this.Acells = vox.frontal * this.mult;                  // área frontal en celdas² (modelo completo)
    this.Aref = this.Acells * dom.dx * dom.dx;              // m²
    this.blockage = this.Acells / ((o.sym ? 2 : 1) * dom.ny * dom.nz);   // fracción de la sección del túnel que tapa el modelo
    this.hist = { t: [], cd: [], cl: [], cs: [], front: [] };
    this.dist = null; this.distSum = null; this.distN = 0;
    this.field = null; this.fieldT = 0;
    this.spf = 10; this.frame = 0; this.gpuMs = 16; this.stepRate = 0;
    this.state = 'running'; this.msg = '';
    this.t0 = performance.now();
    return this;
  }

  /** Re simulado máximo estable para una malla: τ = ½ + 3·U·L/Re ≥ 0,505. */
  reMax(cellsPerL, Ulat) { return Math.floor(3 * Ulat * cellsPerL / 0.005); }

  stop() { if (this.lbm) { this.lbm.dispose(); this.lbm = null; } this.state = 'idle'; }
  pause(on) { if (this.lbm) this.state = on ? 'paused' : 'running'; }

  stepsFor(nL) { return Math.round(nL * this.cellsPerL / this.lp.Ulat); }
  settleSteps() { return this.stepsFor(SETTLE_L + RAMP_L); }
  progress() { return this.lbm ? Math.min(1, this.lbm.steps / this.settleSteps()) : 0; }

  /** Un fotograma: pasos en la GPU (adaptados para no bloquear la interfaz) y lecturas asíncronas. */
  tick() {
    const L = this.lbm;
    if (!L || this.state !== 'running' || this.busy) return;
    const ramp = this.stepsFor(RAMP_L), k = Math.min(1, L.steps / ramp), u = this.lp.Ulat * k * k * (3 - 2 * k);
    L.setParams({ uIn: u, uGround: this.groundMode === GROUND.MOVING ? u : 0 });
    this.frame++;
    const measure = this.frame % 2 === 0 && !L.binsPending;
    const t0 = performance.now();
    this.busy = true;
    L.step(this.spf, measure);
    L.done().then(() => {
      this.busy = false;
      const ms = performance.now() - t0;
      this.gpuMs += (ms - this.gpuMs) * 0.2;
      this.stepRate += (this.spf / Math.max(ms, 1) * 1000 - this.stepRate) * 0.2;
      // ~25 ms de GPU por fotograma: la interfaz sigue fluida
      if (this.gpuMs < 20) this.spf = Math.min(400, Math.ceil(this.spf * 1.15));
      else if (this.gpuMs > 32) this.spf = Math.max(1, Math.floor(this.spf * 0.85));
    });
    if (measure) L.readBins().then(b => this.onBins(b)).catch(() => {});
    const now = performance.now();
    if (now - this.fieldT > 1500 && !this.fieldBusy) {
      this.fieldT = now; this.fieldBusy = true;
      const ds = this.dom.N > 900000 ? 2 : 1;
      const settled = L.steps > this.settleSteps();
      L.readMacro(ds, settled ? 0.25 : 1).then(f => { this.field = f; this.fieldBusy = false; if (this.onField) this.onField(f); }).catch(() => { this.fieldBusy = false; });
    }
  }

  onBins(b) {
    const { lp, dom, mult } = this, nx = dom.nx;
    let fx = 0, fy = 0, fz = 0, mxz = 0;
    for (let i = 0; i < nx; i++) { fx += b[4 * i]; fy += b[4 * i + 1]; fz += b[4 * i + 2]; mxz += b[4 * i + 3]; }
    fx *= mult; fz *= mult; mxz *= mult;
    const qA = 0.5 * lp.Ulat * lp.Ulat * this.Acells;
    const cd = fx / qA, cl = fz / qA, cs = this.o.sym ? 0 : fy / qA;
    if (!Number.isFinite(cd) || Math.abs(cd) > 100) { this.state = 'error'; this.msg = `Inestabilidad numérica (τ = ${lp.tau0.toFixed(4)}): baja el Re simulado o usa una malla más fina.`; return; }
    // reparto de la carga entre ejes (momentos respecto al eje delantero; la resistencia, a su altura, descarga el morro)
    const xF = this.axleCell(this.o.axleF), xR = this.axleCell(this.o.axleR);
    let mom = 0;
    for (let i = 0; i < nx; i++) mom += -b[4 * i + 2] * mult * (i + 0.5 - xF);
    const down = -fz, rear = (mom + mxz) / Math.max(1e-9, xR - xF);
    const front = down > 1e-9 ? (down - rear) / down : NaN;
    const t = this.lbm.steps;
    const H = this.hist;
    H.t.push(t); H.cd.push(cd); H.cl.push(cl); H.cs.push(cs); H.front.push(front);
    (H.down ||= []).push(down); (H.rear ||= []).push(rear);
    if (H.t.length > 4000) for (const k of Object.keys(H)) H[k].splice(0, 1000);
    // distribución por columnas, promediada tras el transitorio
    if (t > this.settleSteps()) {
      if (!this.distSum) { this.distSum = new Float64Array(2 * nx); this.distN = 0; }
      for (let i = 0; i < nx; i++) { this.distSum[2 * i] += b[4 * i] * mult; this.distSum[2 * i + 1] += b[4 * i + 2] * mult; }
      this.distN++;
    }
  }

  axleCell(pct) { return this.vox.xFront + pct / 100 * (this.vox.xRear + 1 - this.vox.xFront); }

  /** Medias tras el transitorio (o los últimos valores si aún no se ha asentado). */
  results() {
    if (!this.lbm) return null;
    const H = this.hist, lp = this.lp, settleT = this.settleSteps();
    let i0 = H.t.findIndex(t => t > settleT);
    const settled = i0 >= 0 && H.t.length - i0 >= 8;
    if (!settled) i0 = Math.max(0, H.t.length - 1);
    const mean = a => { let s = 0, n = 0; for (let i = i0; i < a.length; i++) if (Number.isFinite(a[i])) { s += a[i]; n++; } return n ? s / n : NaN; };
    const std = (a, m) => { let s = 0, n = 0; for (let i = i0; i < a.length; i++) if (Number.isFinite(a[i])) { s += (a[i] - m) ** 2; n++; } return n ? Math.sqrt(s / n) : NaN; };
    const cd = mean(H.cd), cl = mean(H.cl);
    // reparto a partir de las medias de carga y reacción trasera (no la media de cocientes, que diverge si la carga es ~0)
    const mD = H.down ? mean(H.down) : NaN, mR = H.rear ? mean(H.rear) : NaN;
    const front = mD > 1e-9 ? (mD - mR) / mD : NaN;
    const q = lp.q, A = this.Aref;
    const out = { settled, progress: this.progress(), cd, cl, cs: mean(H.cs), clStd: std(H.cl, cl), cdStd: std(H.cd, cd), front, CdA: cd * A, ClA: cl * A, drag: cd * q * A, lift: cl * q * A, Aref: A, lp, dom: this.dom, steps: this.lbm.steps, stepRate: this.stepRate, blockage: this.blockage };
    // distribución de fuerzas a lo largo del coche (N por metro de longitud) y por tercios
    if (this.distSum && this.distN) {
      const nx = this.dom.nx, dx = this.dom.dx, sc = q / (0.5 * lp.Ulat * lp.Ulat) * dx * dx / dx;   // fuerza de red → N, por metro
      const xs = [], fxs = [], fzs = [];
      for (let i = this.vox.xFront - 3; i <= this.vox.xRear + 3; i++) {
        if (i < 0 || i >= nx) continue;
        xs.push((i + 0.5 - this.vox.xFront) / (this.vox.xRear + 1 - this.vox.xFront));
        fxs.push(this.distSum[2 * i] / this.distN * sc); fzs.push(-this.distSum[2 * i + 1] / this.distN * sc);
      }
      // integrales en N: valores por metro × ancho de columna
      const third = (arr, a, b) => dx * arr.reduce((s, v, k) => s + (xs[k] >= a && xs[k] < b ? v : 0), 0);
      const tot = arr => dx * arr.reduce((s, v) => s + v, 0);
      out.dist = { x: xs, drag: fxs, down: fzs, thirdsDown: [third(fzs, -1, 1 / 3), third(fzs, 1 / 3, 2 / 3), third(fzs, 2 / 3, 2)], thirdsDrag: [third(fxs, -1, 1 / 3), third(fxs, 1 / 3, 2 / 3), third(fxs, 2 / 3, 2)], totDown: tot(fzs), totDrag: tot(fxs) };
    }
    return out;
  }

  // ------------------------------------------------------------------ visualización

  /** Campo en un punto del mundo (m) por interpolación trilineal en la rejilla leída. [ρ, ux, uy, uz] o null si sólido/fuera. */
  sample(x, y, z) {
    const F = this.field;
    if (!F) return null;
    const { dom } = this, s = dom.dx * F.ds;
    const mirrored = dom.sym && y < 0;                      // media maqueta: el otro lado es la imagen especular
    if (mirrored) y = -y;
    const gx = (x - dom.x0) / s - 0.5 / F.ds, gy = (y - dom.y0) / s - 0.5 / F.ds, gz = (z - dom.z0) / s - 0.5 / F.ds;
    const i = Math.floor(gx), j = Math.floor(gy), k = Math.floor(gz);
    if (i < 0 || j < 0 || k < 0 || i >= F.mx - 1 || j >= F.my - 1 || k >= F.mz - 1) return null;
    const fx = gx - i, fy = gy - j, fz = gz - k, out = [0, 0, 0, 0];
    let wsum = 0;
    for (let c = 0; c < 8; c++) {
      const a = c & 1, b = (c >> 1) & 1, d = c >> 2;
      const o = 4 * ((i + a) + F.mx * ((j + b) + F.my * (k + d)));
      if (F.data[o] === 0) continue;                        // sólido
      const w = (a ? fx : 1 - fx) * (b ? fy : 1 - fy) * (d ? fz : 1 - fz);
      for (let m = 0; m < 4; m++) out[m] += w * F.data[o + m];
      wsum += w;
    }
    if (wsum < 1e-6) return null;
    for (let m = 0; m < 4; m++) out[m] /= wsum;
    if (mirrored) out[2] = -out[2];
    return out;
  }

  cp(rho) { return (rho - 1) / 3 / (0.5 * this.lp.Ulat * this.lp.Ulat); }

  /** Cp en cada vértice del modelo (busca el fluido más cercano hacia fuera de la superficie). */
  surfaceCp(model) {
    const t = model.tris, n = t.length / 3, out = new Float32Array(n);
    const h = this.dom.dx * (this.field ? this.field.ds : 1);
    for (let v = 0; v < n; v++) {
      const tri = Math.floor(v / 3) * 9;
      const ax = t[tri + 3] - t[tri], ay = t[tri + 4] - t[tri + 1], az = t[tri + 5] - t[tri + 2], bx = t[tri + 6] - t[tri], by = t[tri + 7] - t[tri + 1], bz = t[tri + 8] - t[tri + 2];
      let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      let val = NaN;
      for (const d of [0.8, 1.5, 2.5, -0.8]) {
        const s = this.sample(t[3 * v] + nx * d * h, t[3 * v + 1] + ny * d * h, t[3 * v + 2] + nz * d * h);
        if (s) { val = this.cp(s[0]); break; }
      }
      out[v] = val;
    }
    return out;
  }

  /** Imagen de un plano de corte del campo. plane 'xz' (pos = y), 'xy' (pos = z), 'yz' (pos = x). */
  sliceImage(plane, pos, field, colormap) {
    const F = this.field;
    if (!F) return null;
    const { dom } = this, s = dom.dx * F.ds;
    const X0 = dom.x0, X1 = dom.x0 + dom.nx * dom.dx, Y1 = dom.y0 + dom.ny * dom.dx, Y0 = dom.sym ? -Y1 : dom.y0, Z0 = 0, Z1 = dom.nz * dom.dx;
    const box = { x0: X0, lx: X1 - X0, y0: Y0, ly: Y1 - Y0, z0: Z0, lz: Z1 - Z0 };
    const [U0, U1, V0, V1] = plane === 'xz' ? [X0, X1, Z0, Z1] : plane === 'xy' ? [X0, X1, Y0, Y1] : [Y0, Y1, Z0, Z1];
    const W = Math.max(2, Math.round((U1 - U0) / s)), H = Math.max(2, Math.round((V1 - V0) / s));
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const ctx = cv.getContext('2d'), img = ctx.createImageData(W, H);
    const Ul = this.lp.Ulat;
    for (let jv = 0; jv < H; jv++) for (let iu = 0; iu < W; iu++) {
      const u = U0 + (iu + 0.5) * (U1 - U0) / W, v = V0 + (jv + 0.5) * (V1 - V0) / H;
      const p = plane === 'xz' ? [u, pos, v] : plane === 'xy' ? [u, v, pos] : [pos, u, v];
      const sm = this.sample(...p);
      const o = 4 * ((H - 1 - jv) * W + iu);
      if (!sm) { img.data[o] = 60; img.data[o + 1] = 64; img.data[o + 2] = 72; img.data[o + 3] = 255; continue; }
      let val;
      if (field === 'cp') val = (this.cp(sm[0]) + 1.5) / 2.5;
      else if (field === 'ux') val = (sm[1] / Ul + 0.4) / 1.8;
      else val = Math.hypot(sm[1], sm[2], sm[3]) / Ul / 1.6;
      const c = colormap(val, field);
      img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 235;
    }
    ctx.putImageData(img, 0, 0);
    return { canvas: cv, box };
  }

  /** Líneas de corriente desde un rastrillo delante del modelo (RK2 en el campo leído). */
  streamlines(model, n = 14) {
    if (!this.field) return [];
    const d = model.dims, L = d.length, lines = [];
    const xs = -0.15 * L, h = this.dom.dx * this.field.ds * 0.8;
    const ys = this.dom.sym ? [0.15, 0.45, 0.8].map(f => f * d.width / 2) : [-0.8, -0.4, 0, 0.4, 0.8].map(f => f * d.width / 2);
    for (const y of ys) for (let k = 0; k < Math.ceil(n / ys.length); k++) {
      const z = d.zMin * 0.4 + (k + 0.5) / Math.ceil(n / ys.length) * (d.zMax * 1.15 - d.zMin * 0.4);
      let p = [xs, y, z];
      const ln = [];
      for (let st = 0; st < 1200; st++) {
        const a = this.sample(...p);
        if (!a) break;
        const sp = Math.hypot(a[1], a[2], a[3]);
        ln.push([p[0], p[1], p[2], sp / this.lp.Ulat]);
        if (sp < 1e-5) break;
        const mid = [p[0] + 0.5 * h * a[1] / sp, p[1] + 0.5 * h * a[2] / sp, p[2] + 0.5 * h * a[3] / sp];
        const b = this.sample(...mid);
        if (!b) break;
        const sb = Math.hypot(b[1], b[2], b[3]) || 1;
        p = [p[0] + h * b[1] / sb, p[1] + h * b[2] / sb, p[2] + h * b[3] / sb];
        if (p[0] > d.length * 2.2) break;
      }
      lines.push(ln);
      if (this.dom.sym) lines.push(ln.map(q => [q[0], -q[1], q[2], q[3]]));
    }
    return lines;
  }
}
