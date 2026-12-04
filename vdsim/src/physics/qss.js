// Modelo cuasi-estático (QSS) del vehículo, coherente con vehicle.js.
// Se usa para: (1) el diagrama g-g-V del piloto automático y del lap-sim, (2) el panel "¿Por qué?".
// Capacidades por eje con transferencia de carga (elástica + geométrica + no suspendida),
// sensibilidad a la carga y presión del neumático, aero a la altura de marcha de equilibrio.

import { G, RHO } from './params.js';
import { muX, muY, corneringStiffness } from './pacejka.js';
import { aeroCoeffs } from './aero.js';
import { maxTractiveForce } from './powertrain.js';

const DEG = 180 / Math.PI;

export class QSS {
  constructor(car) {
    this.car = car;
    const p = car.p;
    // rigideces al balanceo por eje [N m / rad]: muelles + barra en serie con neumáticos
    const kF = car.k[0], kR = car.k[2];
    this.KsuspF = (kF / 2 + car.kArbF) * p.tf * p.tf;
    this.KsuspR = (kR / 2 + car.kArbR) * p.tr * p.tr;
    this.KtyreF = car.kt[0] * p.tf * p.tf / 2;
    this.KtyreR = car.kt[2] * p.tr * p.tr / 2;
    this.KphiF = 1 / (1 / this.KsuspF + 1 / this.KtyreF);
    this.KphiR = 1 / (1 / this.KsuspR + 1 / this.KtyreR);
    this._ae = {};
    this._aeroCache = new Map();
  }

  /** Aero en equilibrio cuasi-estático a velocidad v (iteración altura ↔ carga). */
  aeroAt(v) {
    const key = Math.round(v * 4);
    const hit = this._aeroCache.get(key);
    if (hit) return hit;
    const c = this.car;
    const q = 0.5 * RHO * v * v;
    const cF = 1 / c.k[0] + 1 / c.kt[0], cR = 1 / c.k[2] + 1 / c.kt[2];
    let rhF = c.rideF0, rhR = c.rideR0, ae;
    for (let it = 0; it < 12; it++) {
      ae = aeroCoeffs(c, rhF, rhR, this._ae);
      const nF = c.rideF0 - q * ae.clFront / 2 * cF;
      const nR = c.rideR0 - q * ae.clRear / 2 * cR;
      rhF = 0.5 * rhF + 0.5 * Math.max(nF, -0.003);
      rhR = 0.5 * rhR + 0.5 * Math.max(nR, -0.003);
    }
    ae = aeroCoeffs(c, rhF, rhR, this._ae);
    const res = {
      v, q, rhF, rhR, Ff: q * ae.clFront, Fr: q * ae.clRear, D: q * ae.cdA,
      clA: ae.clA, cdA: ae.cdA, clFront: ae.clFront, clRear: ae.clRear, balance: ae.balance,
      clFW: ae.clFW, clRW: ae.clRW, clFL: ae.clFL, cdFW: ae.cdFW, cdRW: ae.cdRW, efficiency: ae.efficiency, hEff: ae.hEff,
    };
    this._aeroCache.set(key, res);
    return res;
  }

  /** Transferencia lateral por eje [N] (a la rueda exterior) para ay [m/s²]. */
  lateralTransfer(ay) {
    // Equilibrio de balanceo con la carrocería (φb) y cada eje (φa, por la deflexión de los neumáticos):
    //   eje:        Kt·φa = Ks·(φb − φa) + Mgeo + Mun
    //   carrocería: Σ Ks·(φb − φa) = ms·ay·(hs − hra) + ms·g·(hs − hra)·φb
    const c = this.car, p = c.p, ms = c.ms;
    const Mroll = ms * ay * (c.hs - c.hra);
    const MgF = ms * (p.b / p.L) * ay * p.hrcF, MgR = ms * (p.a / p.L) * ay * p.hrcR;
    const MuF = (p.mu[0] + p.mu[1]) * ay * p.R[0], MuR = (p.mu[2] + p.mu[3]) * ay * p.R[2];
    const KsF = this.KsuspF, KsR = this.KsuspR, KtF = this.KtyreF, KtR = this.KtyreR;
    const cF = KsF / (KsF + KtF), cR = KsR / (KsR + KtR);
    const phi = (Mroll + cF * (MgF + MuF) + cR * (MgR + MuR)) / (this.KphiF + this.KphiR - ms * G * (c.hs - c.hra));
    const MelF = this.KphiF * phi - cF * (MgF + MuF), MelR = this.KphiR * phi - cR * (MgR + MuR);
    const elF = MelF / p.tf, elR = MelR / p.tr;
    const geoF = MgF / p.tf, geoR = MgR / p.tr, unF = MuF / p.tf, unR = MuR / p.tr;
    return { dF: elF + geoF + unF, dR: elR + geoR + unR, phi, elF, elR, geoF, geoR, unF, unR };
  }

  /** Cargas por rueda en curva estacionaria (curva a izquierdas: rueda exterior = derecha). */
  cornerLoads(v, ay) {
    const c = this.car, ae = this.aeroAt(v), t = this.lateralTransfer(ay);
    const bF = c.Fz0[0] + ae.Ff / 2, bR = c.Fz0[2] + ae.Fr / 2;
    return { FL: bF - t.dF, FR: bF + t.dF, RL: bR - t.dR, RR: bR + t.dR, ae, t };
  }

  axleLatCap(F1, F2, dpi, l = 1) {
    const tp = this.car.tyre;
    const f = F => (F > 0 ? muY(tp, F, dpi, l) * F : 0);
    return f(F1) + f(F2);
  }
  axleLongCap(F1, F2, dpi, l = 1) {
    const tp = this.car.tyre;
    const f = F => (F > 0 ? muX(tp, F, dpi, l) * F : 0);
    return f(F1) + f(F2);
  }

  /** Estado de capacidad lateral para (v, ay). */
  latState(v, ay) {
    const c = this.car, p = c.p, m = p.m;
    const L = this.cornerLoads(v, ay);
    const capF = this.axleLatCap(L.FL, L.FR, c.dpi[0], c.lMu[0]);
    let capR = this.axleLatCap(L.RL, L.RR, c.dpi[2], c.lMu[2]);
    // el eje trasero además debe empujar contra la resistencia (elipse de adherencia)
    const Fx = L.ae.D + c.crr[2] * (L.FL + L.FR + L.RL + L.RR);
    const capRx = this.axleLongCap(L.RL, L.RR, c.dpi[2], c.lMu[2]);
    const u = Math.min(0.95, Fx / Math.max(capRx, 1));
    capR *= Math.sqrt(1 - u * u);
    const reqF = m * ay * p.b / p.L, reqR = m * ay * p.a / p.L;
    return { capF, capR, reqF, reqR, loads: L };
  }

  /** Aceleración lateral máxima en estado estacionario [m/s²] y eje limitante. */
  ayMax(v) {
    let lo = 0, hi = 70;
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi);
      const s = this.latState(v, mid);
      if (s.reqF <= s.capF && s.reqR <= s.capR) lo = mid; else hi = mid;
    }
    const s = this.latState(v, lo);
    const mF = s.capF / Math.max(s.reqF, 1), mR = s.capR / Math.max(s.reqR, 1);
    // margen del eje no limitante: >0 => el eje trasero tiene reserva (coche subvirador en el límite)
    return { ay: lo, limit: mF < mR ? 'front' : 'rear', marginF: mF - 1, marginR: mR - 1, balance: mR - mF, state: s };
  }

  /** Gradiente de subviraje lineal K_us [deg/g] (cargas a 0.5 g). */
  understeerGradient(v) {
    const c = this.car, p = c.p, m = p.m, tp = c.tyre;
    const L = this.cornerLoads(v, 0.5 * G);
    const Cf = corneringStiffness(tp, L.FL, c.dpi[0], c.lKy[0]) + corneringStiffness(tp, L.FR, c.dpi[1], c.lKy[1]);
    const Cr = corneringStiffness(tp, L.RL, c.dpi[2], c.lKy[2]) + corneringStiffness(tp, L.RR, c.dpi[3], c.lKy[3]);
    const K = (m * p.b / p.L) / Cf - (m * p.a / p.L) / Cr;   // rad / (m/s²)
    return { Kus: K * G * DEG, Krad: K, Cf, Cr };
  }

  /** Deceleración máxima [m/s², positiva] con el reparto de frenada del setup. */
  brakeMax(v) {
    const c = this.car, p = c.p, m = p.m;
    const bias = c.setup.brakeBias / 100;
    const bF = (bias / p.R[0]) / (bias / p.R[0] + (1 - bias) / p.R[2]);
    const ae = this.aeroAt(v);
    const evalD = D => {
      const dz = m * D * p.hcg / p.L / 2;
      const FL = c.Fz0[0] + ae.Ff / 2 + dz, RL = c.Fz0[2] + ae.Fr / 2 - dz;
      const capF = this.axleLongCap(FL, FL, c.dpi[0], c.lMu[0]), capR = this.axleLongCap(RL, RL, c.dpi[2], c.lMu[2]);
      const Fb = Math.max(0, m * D - ae.D);
      return { capF, capR, reqF: bF * Fb, reqR: (1 - bF) * Fb, FL, RL };
    };
    let lo = 0, hi = 80;
    for (let it = 0; it < 40; it++) {
      const mid = 0.5 * (lo + hi), s = evalD(mid);
      if (s.reqF <= s.capF && s.reqR <= s.capR) lo = mid; else hi = mid;
    }
    const s = evalD(lo);
    const lockAxle = s.capF / Math.max(s.reqF, 1) < s.capR / Math.max(s.reqR, 1) ? 'front' : 'rear';
    // reparto ideal (ambos ejes al límite a la vez)
    let Di = lo;
    for (let it = 0; it < 30; it++) { const t = evalD(Di); Di = (t.capF + t.capR + ae.D) / m; }
    const t = evalD(Di);
    const idealForce = t.capF / (t.capF + t.capR);
    const idealTorque = (idealForce * p.R[0]) / (idealForce * p.R[0] + (1 - idealForce) * p.R[2]);
    return { D: lo, lockAxle, Dideal: Di, idealBias: idealTorque * 100 };
  }

  /**
   * Aceleración longitudinal máxima [m/s²] (potencia o tracción).
   * @param throttle acelerador máximo permitido (piloto automático por curva); 1 = plena carga
   */
  accelMax(v, throttle = 1) {
    const c = this.car, p = c.p, m = p.m;
    const ae = this.aeroAt(v);
    const mt = maxTractiveForce(p, Math.max(v, 1), throttle);
    const Fe = mt.F;
    // masa equivalente con la inercia rotacional (ruedas + motor reflejado en la marcha usada)
    const ratio = p.gears[mt.gear - 1] * p.finalDrive;
    const mEq = m + p.Iw.reduce((s, I, i) => s + I / (p.R[i] * p.R[i]), 0) + p.engine.inertia * ratio * ratio / (p.R[2] * p.R[2]);
    let A = 5;
    let lim = 'power';
    for (let it = 0; it < 20; it++) {
      const dz = m * A * p.hcg / p.L / 2;
      const RL = c.Fz0[2] + ae.Fr / 2 + dz;
      const capR = this.axleLongCap(RL, RL, c.dpi[2], c.lMu[2]);
      const Fx = Math.min(Fe, capR);
      lim = Fe < capR ? 'power' : 'traction';
      const roll = c.crr[0] * (m * G + ae.Ff + ae.Fr);
      A = 0.5 * A + 0.5 * (Fx - ae.D - roll) / mEq;
    }
    return { A, limit: lim };
  }

  /** Velocidad punta por equilibrio fuerza tractora = resistencias [m/s]. */
  topSpeed() {
    const c = this.car, p = c.p, m = p.m;
    let lo = 10, hi = 130;
    for (let it = 0; it < 50; it++) {
      const v = 0.5 * (lo + hi), ae = this.aeroAt(v);
      const Fe = maxTractiveForce(p, v).F;
      const res = ae.D + c.crr[0] * (m * G + ae.Ff + ae.Fr);
      if (Fe > res) lo = v; else hi = v;
    }
    return lo;
  }

  /** Tablas g-g-V para el perfil de velocidad. */
  ggTables(vmax = 100, dv = 2) {
    const n = Math.floor(vmax / dv) + 1;
    const ay = new Float64Array(n), brk = new Float64Array(n), acc = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const v = Math.max(i * dv, 3);
      ay[i] = this.ayMax(v).ay;
      brk[i] = this.brakeMax(v).D;
      acc[i] = this.accelMax(v).A;
    }
    return { dv, n, ay, brk, acc, vTop: this.topSpeed() };
  }

  /** Tabla de aceleración con el acelerador limitado a `throttle` (misma rejilla que ggTables). */
  accTable(throttle, vmax = 100, dv = 2) {
    const n = Math.floor(vmax / dv) + 1;
    const acc = new Float64Array(n);
    for (let i = 0; i < n; i++) acc[i] = this.accelMax(Math.max(i * dv, 3), throttle).A;
    return acc;
  }

  /** Informe completo para el panel "¿Por qué?". */
  report() {
    const c = this.car, p = c.p;
    const kmh = x => x / 3.6;
    const aeroAt = v => this.aeroAt(kmh(v));
    const lt = this.lateralTransfer(G);
    const totF = lt.dF * p.tf, totR = lt.dR * p.tr;
    const fn = (k, kt, mc) => Math.sqrt(1 / (1 / k + 1 / kt) / mc) / (2 * Math.PI);
    const ay = [90, 150, 230].map(v => ({ v, ...this.ayMax(kmh(v)) }));
    return {
      aero150: aeroAt(150), aero250: aeroAt(250),
      KphiF: this.KphiF / DEG, KphiR: this.KphiR / DEG,       // N m / deg
      lltd: totF / (totF + totR),
      lltdElastic: this.KphiF / (this.KphiF + this.KphiR),
      rollGrad: lt.phi * DEG,                                   // deg / g
      ay,
      kus90: this.understeerGradient(kmh(90)).Kus, kus230: this.understeerGradient(kmh(230)).Kus,
      brk100: this.brakeMax(kmh(100)), brk250: this.brakeMax(kmh(250)),
      acc80: this.accelMax(kmh(80)), acc160: this.accelMax(kmh(160)),
      vTop: this.topSpeed() * 3.6,
      fHeaveF: fn(c.k[0], c.kt[0], c.msCorner[0]), fHeaveR: fn(c.k[2], c.kt[2], c.msCorner[2]),
    };
  }
}
