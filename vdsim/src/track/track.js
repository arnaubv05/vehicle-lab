// Circuito: muestreo de la spline, marco de Frenet discreto, proyección mundo → (s, n),
// superficie (asfalto, pianos, hierba) y rugosidad del asfalto.

import { ClosedCatmullRom, resampleClosedPolyline, smoothCircular } from './spline.js';
import { catalunyaPoints, TRACK_WIDTH, CORNER_NAMES } from './catalunya.js';

export const SURF = { ASPHALT: 0, KERB: 1, GRASS: 2 };

export class Track {
  constructor({ points, width = TRACK_WIDTH, ds = 2, controlSpacing = 12, name = 'Circuito' }) {
    this.name = name;
    // orientación: sentido horario (área con signo negativa en x-este / y-norte)
    let area = 0;
    for (let i = 0; i < points.length; i++) {
      const p = points[i], q = points[(i + 1) % points.length];
      area += p.x * q.y - q.x * p.y;
    }
    this.clockwise = area < 0;
    let ctrl = resampleClosedPolyline(points, controlSpacing);
    for (let pass = 0; pass < 2; pass++) {
      const n = ctrl.length;
      ctrl = ctrl.map((p, i) => {
        const a = ctrl[(i - 1 + n) % n], b = ctrl[(i + 1) % n];
        return { x: 0.5 * p.x + 0.25 * (a.x + b.x), y: 0.5 * p.y + 0.25 * (a.y + b.y) };
      });
    }
    this.controlPoints = ctrl;
    this.spline = new ClosedCatmullRom(ctrl, 0.5);
    const smp = this.spline.sampleUniform(ds);
    const N = smp.N;
    this.N = N; this.ds = smp.ds; this.length = smp.ds * N;
    this.x = smp.x; this.y = smp.y;
    this.s = new Float64Array(N);
    this.tx = new Float64Array(N); this.ty = new Float64Array(N);
    this.nx = new Float64Array(N); this.ny = new Float64Array(N);
    this.heading = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      this.s[i] = i * this.ds;
      const a = (i - 1 + N) % N, b = (i + 1) % N;
      let dx = this.x[b] - this.x[a], dy = this.y[b] - this.y[a];
      const l = Math.hypot(dx, dy);
      dx /= l; dy /= l;
      this.tx[i] = dx; this.ty[i] = dy;
      this.nx[i] = -dy; this.ny[i] = dx;           // normal a la izquierda
      this.heading[i] = Math.atan2(dy, dx);
    }
    // curvatura (con signo: + a izquierdas) por diferencia de rumbo, suavizada
    const kraw = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      let dh = this.heading[(i + 1) % N] - this.heading[(i - 1 + N) % N];
      while (dh > Math.PI) dh -= 2 * Math.PI;
      while (dh < -Math.PI) dh += 2 * Math.PI;
      kraw[i] = dh / (2 * this.ds);
    }
    this.kappa = smoothCircular(kraw, 3);
    this.halfWidth = width / 2;
    this.width = width;

    // pianos: zonas de curvatura significativa (ampliadas ±20 m), lado interior y exterior
    const kz = smoothCircular(this.kappa.map(Math.abs), 6);
    const ext = Math.round(20 / this.ds);
    this.kerbL = new Uint8Array(N); this.kerbR = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (kz[i] > 1 / 300) {
        for (let k = -ext; k <= ext; k++) { const j = (i + k + N) % N; this.kerbL[j] = 1; this.kerbR[j] = 1; }
      }
    }
    this.kerbWidth = 1.5;

    // rugosidad: suma de senos con fase distinta a izquierda y derecha; amplitud decreciente con la
    // longitud de onda (espectro tipo ISO 8608 clase A, asfalto de circuito)
    this.rough = [
      { A: 0.00020, lam: 2.3, ph: 0.3, pn: 0.9 },
      { A: 0.00030, lam: 4.7, ph: 1.7, pn: 0.6 },
      { A: 0.00050, lam: 9.1, ph: 2.2, pn: 0.4 },
      { A: 0.00100, lam: 23, ph: 4.0, pn: 0.25 },
      { A: 0.00180, lam: 61, ph: 0.7, pn: 0.1 },
    ];
    this.detectCorners();
    this.sectors = [0, Math.round(this.length * 0.35), Math.round(this.length * 0.71)];
  }

  static catalunya() {
    return new Track({ points: catalunyaPoints(), name: 'Trazado inspirado en el Circuit de Barcelona-Catalunya' });
  }

  wrapS(s) { const L = this.length; s %= L; return s < 0 ? s + L : s; }
  indexOf(s) { return Math.floor(this.wrapS(s) / this.ds) % this.N; }

  /** Interpola posición/rumbo/curvatura a lo largo de la línea central. */
  sampleAt(s, out = {}) {
    s = this.wrapS(s);
    const f = s / this.ds, i = Math.floor(f) % this.N, j = (i + 1) % this.N, t = f - Math.floor(f);
    out.x = this.x[i] + t * (this.x[j] - this.x[i]);
    out.y = this.y[i] + t * (this.y[j] - this.y[i]);
    out.tx = this.tx[i]; out.ty = this.ty[i]; out.nx = this.nx[i]; out.ny = this.ny[i];
    out.heading = Math.atan2(out.ty, out.tx);
    out.kappa = this.kappa[i] + t * (this.kappa[j] - this.kappa[i]);
    return out;
  }

  /**
   * Proyección de un punto (X, Y) sobre la línea central.
   * @param hint índice de partida para la búsqueda local (o -1 para búsqueda global)
   */
  project(X, Y, hint = -1, out = {}) {
    const N = this.N;
    let best = -1, bestD = Infinity;
    if (hint >= 0) {
      let i = hint;
      let d = (this.x[i] - X) ** 2 + (this.y[i] - Y) ** 2;
      for (let dir = -1; dir <= 1; dir += 2) {
        let j = i, dj = d;
        for (let k = 0; k < 400; k++) {
          const nj = (j + dir + N) % N;
          const dn = (this.x[nj] - X) ** 2 + (this.y[nj] - Y) ** 2;
          if (dn >= dj) break;
          j = nj; dj = dn;
        }
        if (dj < bestD) { bestD = dj; best = j; }
      }
      if (bestD > 60 * 60) best = -1;
    }
    if (best < 0) {
      for (let i = 0; i < N; i++) {
        const d = (this.x[i] - X) ** 2 + (this.y[i] - Y) ** 2;
        if (d < bestD) { bestD = d; best = i; }
      }
    }
    const dx = X - this.x[best], dy = Y - this.y[best];
    const along = dx * this.tx[best] + dy * this.ty[best];
    out.i = best;
    out.s = this.wrapS(this.s[best] + along);
    out.n = dx * this.nx[best] + dy * this.ny[best];
    out.heading = this.heading[best];
    return out;
  }

  /** Altura de la rugosidad del asfalto en (s, n) [m]. */
  roadZ(s, n) {
    let z = 0;
    for (const r of this.rough) z += r.A * Math.sin(2 * Math.PI * s / r.lam + r.ph + r.pn * n);
    return z;
  }

  /** Superficie en (s, n): {type, z, mu, rr, onTrack}. */
  surfaceAt(s, n, out = {}) {
    const i = this.indexOf(s);
    const hw = this.halfWidth, an = Math.abs(n);
    const kerb = n > 0 ? this.kerbL[i] : this.kerbR[i];
    if (an <= hw) {
      out.type = SURF.ASPHALT; out.z = this.roadZ(s, n); out.mu = 1.0; out.rr = 1.0; out.onTrack = true;
    } else if (kerb && an <= hw + this.kerbWidth) {
      const ph = (s / 1.2) % 1;
      out.type = SURF.KERB; out.z = 0.010 * Math.sin(Math.PI * ph) + 0.004; out.mu = 0.92; out.rr = 1.5; out.onTrack = true;
    } else {
      out.type = SURF.GRASS; out.z = 0.012 * Math.sin(2 * Math.PI * s / 1.7) * Math.sin(n * 2.1); out.mu = 0.55; out.rr = 8.0; out.onTrack = false;
    }
    return out;
  }

  detectCorners() {
    const N = this.N, k = smoothCircular(this.kappa, 8);
    const th = 1 / 260;
    const corners = [];
    let inC = false, start = 0, peak = 0, peakI = 0, sign = 0;
    // empezar en un punto recto para no partir una curva
    let i0 = 0;
    for (let i = 0; i < N; i++) if (Math.abs(k[i]) < th * 0.3) { i0 = i; break; }
    for (let c = 0; c <= N; c++) {
      const i = (i0 + c) % N;
      const a = Math.abs(k[i]);
      const sg = Math.sign(k[i]);
      if (!inC && a > th) { inC = true; start = i; peak = a; peakI = i; sign = sg; }
      else if (inC && (a < th * 0.6 || sg !== sign)) {
        inC = false;
        corners.push({ start, end: i, apex: peakI, kappa: peak * sign, s: this.s[peakI] });
        if (a > th) { inC = true; start = i; peak = a; peakI = i; sign = sg; }
      } else if (inC && a > peak) { peak = a; peakI = i; }
    }
    corners.sort((p, q) => p.s - q.s);
    // fusionar curvas muy próximas del mismo sentido
    const merged = [];
    for (const c of corners) {
      const last = merged[merged.length - 1];
      if (last && Math.sign(last.kappa) === Math.sign(c.kappa) && c.s - last.s < 70) {
        if (Math.abs(c.kappa) > Math.abs(last.kappa)) { last.apex = c.apex; last.s = c.s; last.kappa = c.kappa; }
        last.end = c.end;
      } else merged.push({ ...c });
    }
    merged.forEach((c, j) => { c.name = merged.length === CORNER_NAMES.length ? CORNER_NAMES[j] : `C${j + 1}`; c.radius = 1 / Math.abs(c.kappa); });
    this.corners = merged;
  }
}
