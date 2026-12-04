// Piloto automático que sigue la trazada ideal con el perfil de velocidad del setup.
//
// Lateral (modelo de piloto con punto de previsión):
//   e_pred = e + v·Tp·sin(χ − ψ_línea)                 error lateral previsto a Tp segundos
//   κ_cmd  = κ_línea(s + v·t_ff) − 2·e_pred/(Tp²·v²) − k_I·∫e
//   δ      = (L + K_us·v²)·κ_cmd + k_r·(v·κ_línea − r)  feedforward con el gradiente de subviraje del setup
// Longitudinal:
//   a_cmd = a_ff(perfil) + K_v (v_obj − v) → fuerza → acelerador / freno
//   gestión de deslizamiento (habilidad del piloto): limita acelerador si κ_tras > κ_pico y freno si κ < −κ_pico
//   detección de límite: si el coche se abre de la trazada (subviraje), reduce la velocidad objetivo.

import { QSS } from '../physics/qss.js';
import { planProfile, cornerEstimates } from './driverPlan.js';
import { maxTractiveForce } from '../physics/powertrain.js';
import { RHO } from '../physics/params.js';
import { peakSlipRatio, peakSlipAngle, muY, tyreForces } from '../physics/pacejka.js';

const wrapPi = a => { while (a > Math.PI) a -= 2 * Math.PI; while (a < -Math.PI) a += 2 * Math.PI; return a; };

export class Autopilot {
  /**
   * @param opts.track    circuito (necesario para los ajustes por curva; sin él el piloto ignora el plan)
   * @param opts.corners  ajustes por curva { [nombre]: {gas, brake} } (ver driverPlan.js)
   */
  constructor(line, car, opts = {}) {
    this.line = line;
    this.push = opts.push ?? 0.97;
    this.track = opts.track || null;
    this.corners = opts.corners || {};
    this.proj = {}; this.hint = -1;
    this.eInt = 0;
    this.brakeMod = 1; this.thrMod = 1;
    this.gasCap = null;
    this.setCar(car);
  }

  /** Recalcula las tablas g-g-V, las ganancias y el perfil de velocidad para un nuevo setup. */
  setCar(car) {
    this.car = car;
    const q = new QSS(car);
    this.qss = q;
    this.tab = q.ggTables(100, 2);
    this.accTabs = new Map();       // tablas de aceleración a carga parcial (caché por setup)
    this.rebuildProfile();
    const ug = q.understeerGradient(150 / 3.6);
    this.Kus = ug.Krad; this.Cf = ug.Cf;
    this.kappaPeak = peakSlipRatio(car.tyre, 3000, car.dpi[0]);
    this.alphaPeakF = peakSlipAngle(car.tyre, 3500, car.dpi[0]);
    this.alphaPeakR = peakSlipAngle({ ...car.tyre, pKy1: car.tyre.pKy1 * car.lKy[2] }, 3500, car.dpi[2]);
    // forma normalizada de la curva Fy(α)/Fy_pico en α ∈ [0, α_pico] para invertirla
    const o = {}, n = 64;
    tyreForces(car.tyre, 3500, 0, this.alphaPeakF, car.dpi[0], 1, o);
    const Fp = Math.abs(o.Fy);
    this.shapeF = new Float64Array(n + 1);
    for (let i = 0; i <= n; i++) { tyreForces(car.tyre, 3500, 0, this.alphaPeakF * i / n, car.dpi[0], 1, o); this.shapeF[i] = Math.abs(o.Fy) / Fp; }
    const p = car.p;
    this.brakeForceFull = car.brakeT.reduce((s, T, i) => s + T / p.R[i], 0);
  }

  setPush(push) { this.push = push; this.setCar(this.car); }

  /** Perfil de velocidad (y límite de acelerador por punto) con la trazada y los ajustes por curva actuales. */
  rebuildProfile() {
    const pl = planProfile(this.line, this.tab, this.corners, { track: this.track, qss: this.qss, accTabs: this.accTabs, push: this.push });
    this.planned = pl;
    this.profile = pl.profile;
    this.vRef = pl.profile.v;
    this.zones = pl.zones;
    this.gasCap = pl.arrays && pl.arrays.anyGas ? pl.arrays.gas : null;
  }

  /** Nueva trazada (editada por el usuario): no cambia las tablas del setup, solo el perfil. */
  setLine(line) {
    this.line = line;
    this.proj = {}; this.hint = -1;
    this.rebuildProfile();
  }

  /** Nuevos ajustes por curva. */
  setCorners(corners) {
    this.corners = corners || {};
    this.rebuildProfile();
  }

  /** Δt estimado por curva (modelo cuasi-estático) con los ajustes actuales. */
  estimates() {
    return cornerEstimates(this.line, this.tab, this.corners, { track: this.track, qss: this.qss, accTabs: this.accTabs, push: this.push }, this.planned);
  }

  /** x/α_pico tal que Fy(x)/Fy_pico = r (búsqueda en la tabla monótona). */
  invShape(r) {
    const t = this.shapeF, n = t.length - 1;
    if (r >= 1) return 1;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] < r) lo = m; else hi = m; }
    const f = (r - t[lo]) / (t[hi] - t[lo] || 1);
    return (lo + f) / n;
  }

  /** Calcula las entradas de control para el estado actual del vehículo. */
  update(veh, dt) {
    const line = this.line, car = this.car, p = car.p;
    const pr = line.project(veh.x, veh.y, this.hint, this.proj);
    this.hint = pr.i;
    const v = Math.max(veh.speed, 1);
    const e = pr.n;
    const course = veh.psi + Math.atan2(veh.v, Math.max(Math.abs(veh.u), 0.5));
    const eChi = wrapPi(course - pr.heading);

    // --- lateral ---
    const Tp = Math.min(0.85, Math.max(0.45, 0.35 + 0.006 * v));
    const kFF = line.interp(line.kappa, pr.s + v * 0.06);
    const ePred = e + v * Tp * Math.sin(eChi);
    this.eInt = this.eInt * (1 - 0.08 * dt) + e * dt;
    this.eInt = Math.max(-4, Math.min(4, this.eInt));
    const aCorr = -2 * ePred / (Tp * Tp) - 1.6 * this.eInt;
    const kCmd = kFF + aCorr / Math.max(v * v, 36);
    let delta;
    const u = Math.max(veh.u, 5);
    if (veh.u > 8) {
      // modelo inverso: fuerza lateral delantera necesaria -> ángulo de deriva delantero -> volante
      // δ = β + a·r/u + α_cmd  (si la trasera desliza, β crece y el volante contravolantea solo)
      const aDes = v * v * kCmd, rDes = v * kCmd;
      const FyfReq = p.m * p.b / p.L * aDes + p.Iz / p.a * 3.0 * (rDes - veh.r);
      // inversa no lineal de la MF con la capacidad actual del eje delantero
      const tp = car.tyre;
      const Fpk = muY(tp, veh.Fz[0], car.dpi[0], car.lMu[0]) * veh.Fz[0] + muY(tp, veh.Fz[1], car.dpi[1], car.lMu[1]) * veh.Fz[1];
      const ratio = Math.min(1, Math.abs(FyfReq) / Math.max(Fpk, 500));
      const aCmd = Math.sign(FyfReq) * this.alphaPeakF * this.invShape(ratio);
      delta = veh.beta + p.a * veh.r / u + aCmd;
    } else {
      delta = (p.L + this.Kus * v * v) * kCmd;
    }
    delta = Math.max(-p.maxSteer, Math.min(p.maxSteer, delta));

    // --- longitudinal ---
    const sAhead = pr.s + v * 0.12;
    const vP = line.interp(this.vRef, sAhead);
    const v2 = line.interp(this.vRef, sAhead + 6);
    const aFF = (v2 * v2 - vP * vP) / 12;
    let vT = vP;
    // si el coche se abre hacia el exterior de la curva más de 1 m, el piloto levanta
    const outside = -e * Math.sign(kFF);
    if (outside > 1.0 && Math.abs(kFF) > 1 / 600) vT *= Math.max(0.85, 1 - 0.03 * (outside - 1.0));
    const aCmd = aFF + 3.0 * (vT - v);
    const drag = 0.5 * RHO * veh.u * veh.u * veh.cdA;
    const Freq = p.m * aCmd + drag + 0.012 * p.m * 9.81;
    let thr = 0, brk = 0;
    if (Freq >= 0) {
      const Fmax = maxTractiveForce(p, v).F;
      thr = Math.min(1, Freq / Math.max(Fmax, 1));
      if (vT - v > 2) thr = 1;
      // ajuste de gas de la curva: el piloto nunca pisa más que el límite en esa salida
      if (this.gasCap) thr = Math.min(thr, this.gasCap[pr.i]);
    } else {
      brk = Math.min(1, -Freq / this.brakeForceFull);
      if (v - vT > 4) brk = Math.max(brk, 0.85);
    }

    // gestión de deslizamiento (modulación del piloto)
    const kp = this.kappaPeak;
    const kMin = Math.min(veh.kappa[0], veh.kappa[1], veh.kappa[2], veh.kappa[3]);
    const kRear = Math.max(veh.kappa[2], veh.kappa[3]);
    if (brk > 0 && kMin < -1.1 * kp) this.brakeMod = Math.max(0.3, this.brakeMod - 6 * dt);
    else this.brakeMod = Math.min(1, this.brakeMod + 3 * dt);
    // deriva trasera cerca del pico (o sobreviraje) -> el piloto dosifica el acelerador
    const aR = Math.abs(0.5 * (veh.alpha[2] + veh.alpha[3]));
    const overRear = aR / this.alphaPeakR;
    const slide = thr > 0 && (kRear > 1.2 * kp || overRear > 0.95);
    if (slide) this.thrMod = Math.max(0.0, this.thrMod - 8 * dt);
    else this.thrMod = Math.min(1, this.thrMod + 2.5 * dt);
    thr *= this.thrMod; brk *= this.brakeMod;

    this.target = vT; this.err = e;
    return { steer: delta, throttle: thr, brake: brk, autoShift: true };
  }

  reset() { this.hint = -1; this.eInt = 0; this.brakeMod = 1; this.thrMod = 1; }
}
