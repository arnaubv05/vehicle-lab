// Historia de coeficientes, medias tras el transitorio, espectro y promedios de sondas.
import { peakFrequency } from './fft.js';

const KEYS = ['cl', 'cd', 'cm', 'cl2'];
const MAX = 8000;

export class Monitor {
  constructor() { this.clear(0); }

  clear(step) {
    this.t = []; for (const k of KEYS) this[k] = [];
    this.markChange(step);
  }

  /** Marca un cambio de configuración: las medias se reinician a partir de aquí. */
  markChange(step) {
    this.tChange = step;
    this.probeN = 0; this.cpSum = null; this.utSum = null; this.cpLast = null; this.utLast = null;
  }

  add(step, c) {
    this.t.push(step);
    for (const k of KEYS) this[k].push(c[k]);
    if (this.t.length > MAX) { this.t.splice(0, 1000); for (const k of KEYS) this[k].splice(0, 1000); }
  }

  /** Índice de la primera muestra válida para promediar. */
  start(settle) {
    const t0 = this.tChange + settle;
    let i = this.t.length;
    while (i > 0 && this.t[i - 1] >= t0) i--;
    return i;
  }

  /** Remuestreo uniforme de la ventana de promedio (para medias ponderadas en tiempo y FFT). */
  uniform(key, settle, dtStep) {
    const i0 = this.start(settle);
    const t = this.t, v = this[key];
    if (t.length - i0 < 4) return null;
    const ta = t[i0], tb = t[t.length - 1];
    const n = Math.floor((tb - ta) / dtStep);
    if (n < 4) return null;
    const out = new Array(n);
    let j = i0;
    for (let k = 0; k < n; k++) {
      const tt = ta + k * dtStep;
      while (j < t.length - 2 && t[j + 1] < tt) j++;
      const u = (tt - t[j]) / (t[j + 1] - t[j] || 1);
      out[k] = v[j] + Math.max(0, Math.min(1, u)) * (v[j + 1] - v[j]);
    }
    return out;
  }

  /**
   * Estadística de la ventana: medias, desviación, amplitud y frecuencia dominante de Cl.
   * settle: pasos de transitorio; dtStep: paso del remuestreo; Lref, U en unidades de red.
   */
  stats(settle, { Lref, U, dtStep = 20 } = {}) {
    const steps = (this.t.length ? this.t[this.t.length - 1] : this.tChange) - this.tChange;
    const out = { settled: steps >= settle, progress: Math.min(1, steps / Math.max(1, settle)), window: Math.max(0, steps - settle) };
    for (const k of KEYS) {
      const u = this.uniform(k, settle, dtStep);
      if (!u) { out[k] = NaN; continue; }
      const m = u.reduce((a, b) => a + b, 0) / u.length;
      const sd = Math.sqrt(u.reduce((a, b) => a + (b - m) ** 2, 0) / u.length);
      out[k] = m; out[k + 'Std'] = sd;
      out[k + 'Min'] = Math.min(...u); out[k + 'Max'] = Math.max(...u);
      if (k === 'cl') out.clSeries = u;
    }
    // asentado = transitorio superado y al menos 0.3 L/U de ventana de promedio con datos
    const minWin = Lref && U ? 0.3 * Lref / U : 0;
    out.settled = out.settled && Number.isFinite(out.cl) && out.window >= minWin;
    out.St = NaN; out.fLat = NaN; out.periodic = false;
    if (out.clSeries && out.clSeries.length > 64 && Lref && U) {
      const pk = peakFrequency(out.clSeries, 1 / dtStep);
      out.fLat = pk.f;
      out.St = pk.f * Lref / U;
      const amp = (out.clMax - out.clMin) / 2;
      // periodicidad: amplitud apreciable y al menos 3 periodos en la ventana
      out.periodic = amp > 0.02 && pk.f * out.clSeries.length * dtStep > 3;
      out.spec = { f: pk.freq, a: pk.spec };
      out.clAmp = amp;
    }
    return out;
  }

  /** Acumula sondas (ρ, u_t) tras el transitorio. */
  addProbes(buf, n, step, settle) {
    this.cpLast = new Float32Array(n); this.utLast = new Float32Array(n);
    for (let k = 0; k < n; k++) { this.cpLast[k] = buf[4 * k]; this.utLast[k] = buf[4 * k + 1]; }
    if (step < this.tChange + settle) return;
    if (!this.cpSum || this.cpSum.length !== n) { this.cpSum = new Float64Array(n); this.utSum = new Float64Array(n); this.probeN = 0; }
    for (let k = 0; k < n; k++) { this.cpSum[k] += buf[4 * k]; this.utSum[k] += buf[4 * k + 1]; }
    this.probeN++;
  }

  /** ρ y u_t medios (o instantáneos si aún no hay media). */
  probeMean() {
    if (this.probeN > 0) return { rho: Array.from(this.cpSum, v => v / this.probeN), ut: Array.from(this.utSum, v => v / this.probeN), mean: true, n: this.probeN };
    if (this.cpLast) return { rho: Array.from(this.cpLast), ut: Array.from(this.utLast), mean: false, n: 0 };
    return null;
  }
}

/**
 * Análisis de superficie: Cp por lado, separación, Cp mínimo, resistencia de presión.
 * probes: [{s, side, elem, nx, ny, ds}], pm: {rho, ut}, lp: parámetros de red, Lref en celdas.
 */
export function surfaceAnalysis(probes, pm, lp, Lref, kind, extra = {}) {
  if (!pm || !probes.length) return null;
  const cp = pm.rho.map(r => lp.cp(r));
  let cdp = 0, clp = 0;
  probes.forEach((p, k) => { cdp += -cp[k] * p.nx * p.ds; clp += -cp[k] * p.ny * p.ds; });
  cdp /= Lref; clp /= Lref;
  const sides = {};
  probes.forEach((p, k) => {
    const key = `${p.elem}:${p.side}`;
    (sides[key] = sides[key] || { elem: p.elem, side: p.side, pts: [] }).pts.push({ s: p.s, cp: cp[k], ut: pm.ut[k] / lp.Ulat, k });
  });
  for (const sd of Object.values(sides)) sd.pts.sort((a, b) => a.s - b.s);
  let cpMin = Infinity, cpMinAt = null;
  probes.forEach((p, k) => { if (cp[k] < cpMin) { cpMin = cp[k]; cpMinAt = p; } });
  // separación: primer tramo sostenido de flujo inverso junto a la pared tras el pico de succión
  const seps = [];
  for (const sd of Object.values(sides)) {
    const P = sd.pts;
    if (P.length < 6) continue;
    const s0 = P[0].s, s1 = P[P.length - 1].s, span = s1 - s0;
    let sep = null, reatt = null;
    for (let i = 1; i < P.length - 1; i++) {
      const rel = (P[i].s - s0) / span;
      if (rel < 0.04 || rel > 0.985) continue;
      if (sep === null && P[i].ut < 0 && P[i + 1].ut < 0) sep = P[i].s;
      else if (sep !== null && reatt === null && P[i].ut > 0 && P[i + 1].ut > 0) reatt = P[i].s;
    }
    if (sep !== null) seps.push({ elem: sd.elem, side: sd.side, s: sep, reatt, revFrac: P.filter(q => q.ut < 0).length / P.length });
  }
  return { cp, sides, cdp, clp, cpMin, cpMinAt, seps };
}
