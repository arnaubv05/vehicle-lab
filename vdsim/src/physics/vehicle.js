// Modelo de vehículo de 14 grados de libertad, integrado a paso fijo (1 kHz).
//
//  GDL planos (3):        x, y, ψ   (velocidades u, v, r en ejes del vehículo; ISO: x adelante, y izquierda, z arriba)
//  Masa suspendida (3):   heave zb, cabeceo θ (+ morro abajo), balanceo φ (+ lado izquierdo arriba)
//  No suspendidas (4):    desplazamiento vertical zu_i de cada rueda
//  Giro de ruedas (4):    ω_i
//  Estados auxiliares:    ángulo de deriva relajado α_i, marcha, temporizador de cambio, ángulo de dirección
//
// Índices de esquina: 0 FL, 1 FR, 2 RL, 3 RR.
// Integración: Euler semi-implícito (velocidades, luego posiciones); giro de rueda semi-implícito
// linealizando Fx(κ) para que sea estable a cualquier velocidad.

import { G, RHO } from './params.js';
import { tyreForces } from './pacejka.js';
import { aeroCoeffs } from './aero.js';
import { engineTorque, totalRatio, lsdTransfer, RPM2RAD } from './powertrain.js';

const VLOW = 2.0;    // velocidad mínima en los denominadores de deslizamiento [m/s]

export const FLAT_ENV = {
  surface(i, X, Y, out) { out.z = 0; out.mu = 1; out.rr = 1; out.onTrack = true; return out; },
};

export class Vehicle {
  constructor(car) {
    this.car = car;
    this.zu = new Float64Array(4); this.zud = new Float64Array(4);
    this.w = new Float64Array(4); this.alpha = new Float64Array(4);
    this.Fz = new Float64Array(4); this.FxW = new Float64Array(4); this.FyW = new Float64Array(4);
    this.FxB = new Float64Array(4); this.FyB = new Float64Array(4);
    this.kappa = new Float64Array(4); this.zroad = new Float64Array(4); this.zroadPrev = new Float64Array(4);
    this.mu = new Float64Array(4); this.onTrack = [true, true, true, true];
    this.susp = new Float64Array(4); this.wheelAngle = new Float64Array(4);
    this.kStiff = new Float64Array(4); this.vxW = new Float64Array(4);
    this._tyre = {}; this._surf = {}; this._aero = {};
    this.reset(0, 0, 0, 0);
  }

  /** Cambia el setup en caliente (la física usa los nuevos parámetros desde el siguiente paso). */
  setCar(car) { this.car = car; }

  reset(x, y, psi, speed) {
    const c = this.car, p = c.p;
    this.x = x; this.y = y; this.psi = psi;
    this.u = speed; this.v = 0; this.r = 0;
    this.zb = 0; this.zbd = 0; this.th = 0; this.thd = 0; this.ph = 0; this.phd = 0;
    this.zu.fill(0); this.zud.fill(0); this.alpha.fill(0);
    for (let i = 0; i < 4; i++) this.w[i] = speed / p.R[i];
    this.steer = 0; this.throttle = 0; this.brake = 0;
    this.shiftT = 0; this.shiftCool = 0;
    this.gear = 1;
    if (speed > 0) {
      for (let g = p.gears.length; g >= 1; g--) {
        const rpm = speed / p.R[2] * totalRatio(p, g) / RPM2RAD;
        if (rpm < 9700) this.gear = g; else break;
      }
    }
    this.ax = 0; this.ay = 0; this.time = 0; this.odo = 0;
    this.prevX = x; this.prevY = y; this.prevPsi = psi;
    for (let i = 0; i < 4; i++) { this.zroad[i] = 0; this.zroadPrev[i] = 0; }
    this.settleVertical(speed);
    this.updateOutputsStatic(speed);
  }

  /** Coloca la carrocería en el equilibrio cuasi-estático bajo la carga aero de la velocidad dada. */
  settleVertical(speed) {
    const c = this.car, p = c.p;
    const q = 0.5 * RHO * speed * speed;
    for (let it = 0; it < 8; it++) {
      const rhF = c.rideF0 + this.zb - p.a * this.th, rhR = c.rideR0 + this.zb + p.b * this.th;
      const ae = aeroCoeffs(c, rhF, rhR, this._aero);
      const dF = [q * ae.clFront / 2, q * ae.clFront / 2, q * ae.clRear / 2, q * ae.clRear / 2];
      const zbc = [0, 0, 0, 0];
      for (let i = 0; i < 4; i++) {
        this.zu[i] = -dF[i] / c.kt[i];
        zbc[i] = this.zu[i] - dF[i] / c.k[i];
      }
      const zf = (zbc[0] + zbc[1]) / 2, zr = (zbc[2] + zbc[3]) / 2;
      this.th = (zr - zf) / p.L;
      this.zb = zf + p.a * this.th;
    }
  }

  updateOutputsStatic(speed) {
    const c = this.car;
    for (let i = 0; i < 4; i++) { this.Fz[i] = c.Fz0[i]; this.FxW[i] = 0; this.FyW[i] = 0; this.kappa[i] = 0; }
    const p = c.p;
    this.rhF = c.rideF0 + this.zb - p.a * this.th; this.rhR = c.rideR0 + this.zb + p.b * this.th;
    const ae = aeroCoeffs(c, this.rhF, this.rhR, this._aero);
    const q = 0.5 * RHO * speed * speed;
    this.downF = q * ae.clFront; this.downR = q * ae.clRear; this.drag = q * ae.cdA;
    this.aeroBalance = ae.balance; this.clA = ae.clA; this.cdA = ae.cdA;
    this.rpm = speed / p.R[2] * totalRatio(p, this.gear) / RPM2RAD;
    this.plankF = 0; this.plankR = 0;
  }

  get speed() { return Math.hypot(this.u, this.v); }
  get beta() { return Math.atan2(this.v, Math.max(Math.abs(this.u), 0.5)); }

  /**
   * Avanza un paso de integración.
   * @param dt   paso [s] (1e-3)
   * @param inp  {steer [rad de rueda], throttle 0..1, brake 0..1, shiftUp, shiftDown, autoShift}
   * @param env  entorno con surface(i, X, Y, out) -> {z, mu, rr, onTrack}
   */
  step(dt, inp, env = FLAT_ENV) {
    const c = this.car, p = c.p, tp = c.tyre;
    const m = p.m, ms = c.ms, fs = ms / m;
    this.prevX = this.x; this.prevY = this.y; this.prevPsi = this.psi;

    // --- actuadores ---
    const sTarget = Math.max(-p.maxSteer, Math.min(p.maxSteer, inp.steer || 0));
    const dsMax = p.steerRate * dt;
    this.steer += Math.max(-dsMax, Math.min(dsMax, sTarget - this.steer));
    this.throttle = Math.max(0, Math.min(1, inp.throttle || 0));
    this.brake = Math.max(0, Math.min(1, inp.brake || 0));

    const cpsi = Math.cos(this.psi), spsi = Math.sin(this.psi);
    const u = this.u, v = this.v, r = this.r;
    const cd = Math.cos(this.steer), sd = Math.sin(this.steer);
    const surf = this._surf, to = this._tyre;

    // --- neumáticos ---
    let sFx = 0, sFy = 0, sMz = 0;
    for (let i = 0; i < 4; i++) {
      const xi = c.xi[i], yi = c.yi[i];
      const front = i < 2;
      const cdi = front ? cd : 1, sdi = front ? sd : 0;
      const vxB = u - r * yi, vyB = v + r * xi;
      const vxW = vxB * cdi + vyB * sdi;
      const vyW = -vxB * sdi + vyB * cdi;
      const X = this.x + xi * cpsi - yi * spsi, Y = this.y + xi * spsi + yi * cpsi;
      env.surface(i, X, Y, surf);
      this.zroadPrev[i] = this.zroad[i]; this.zroad[i] = surf.z; this.mu[i] = surf.mu; this.onTrack[i] = surf.onTrack;
      // carga vertical desde la deflexión del neumático
      const defl = c.tyreDefl0[i] - this.zu[i] + surf.z;
      const ddefl = -this.zud[i] + (surf.z - this.zroadPrev[i]) / dt;
      let Fz = defl > 0 ? c.kt[i] * defl + p.ct * ddefl : 0;
      if (Fz < 0) Fz = 0;
      this.Fz[i] = Fz;
      // deslizamientos
      const den = Math.max(Math.abs(vxW), VLOW);
      const kap = (this.w[i] * p.R[i] - vxW) / den;
      const aRaw = Math.atan2(vyW, den);
      const kr = (Math.abs(vxW) + 1.0) / tp.sigmaY * dt;
      this.alpha[i] = (this.alpha[i] + kr * aRaw) / (1 + kr);
      this.kappa[i] = kap;
      tyreForces(tp, Fz, kap, this.alpha[i], c.dpi[i], surf.mu * c.lMu[i], to, c.lKy[i], c.lKx[i]);
      this.FxW[i] = to.Fx; this.FyW[i] = to.Fy;
      this.kStiff[i] = to.dFxdk;
      const FxB = to.Fx * cdi - to.Fy * sdi;
      const FyB = to.Fx * sdi + to.Fy * cdi;
      this.FxB[i] = FxB; this.FyB[i] = FyB;
      sFx += FxB; sFy += FyB; sMz += xi * FyB - yi * FxB;
      this.vxW[i] = vxW;
    }

    // --- aerodinámica y fondo plano ---
    const rhF = c.rideF0 + this.zb - p.a * this.th;
    const rhR = c.rideR0 + this.zb + p.b * this.th;
    const ae = aeroCoeffs(c, rhF, rhR, this._aero);
    const q = 0.5 * RHO * u * u;
    const Faf = q * ae.clFront, Far = q * ae.clRear;
    const D = q * ae.cdA * (u >= 0 ? 1 : -1);
    let FpF = 0, FpR = 0;
    if (rhF < 0) FpF = Math.max(0, -p.plankK * rhF - p.plankC * (this.zbd - p.a * this.thd));
    if (rhR < 0) FpR = Math.max(0, -p.plankK * rhR - p.plankC * (this.zbd + p.b * this.thd));
    const plankDrag = p.plankMu * (FpF + FpR) * (u >= 0 ? 1 : -1);

    // --- dinámica plana ---
    const FxTot = sFx - D - plankDrag;
    const ax = FxTot / m, ay = sFy / m;
    const du = ax + v * r, dv = ay - u * r, dr = sMz / p.Iz;

    // --- suspensión ---
    const zbc = this._zbc || (this._zbc = new Float64Array(4));
    const Fsus = this._Fsus || (this._Fsus = new Float64Array(4));
    const Ju = this._Ju || (this._Ju = new Float64Array(4));
    const Fu = this._Fu || (this._Fu = new Float64Array(4));
    for (let i = 0; i < 4; i++) {
      const xi = c.xi[i], yi = c.yi[i];
      zbc[i] = this.zb + yi * this.ph - xi * this.th;
      const zbcd = this.zbd + yi * this.phd - xi * this.thd;
      const s = this.zu[i] - zbc[i], sdot = this.zud[i] - zbcd;
      this.susp[i] = s;
      Fsus[i] = c.k[i] * s + c.c[i] * sdot;
    }
    const dArbF = c.kArbF * (this.susp[0] - this.susp[1]);
    const dArbR = c.kArbR * (this.susp[2] - this.susp[3]);
    Fsus[0] += dArbF; Fsus[1] -= dArbF; Fsus[2] += dArbR; Fsus[3] -= dArbR;
    for (let i = 0; i < 4; i++) if (c.Fs0[i] + Fsus[i] < 0) Fsus[i] = -c.Fs0[i]; // extensión total: el muelle no tira

    // transferencia geométrica (centros de balanceo, anti-dive/anti-squat) y de masas no suspendidas
    const FyAxF = (this.FyB[0] + this.FyB[1]) * fs, FyAxR = (this.FyB[2] + this.FyB[3]) * fs;
    const JlatF = FyAxF * p.hrcF / p.tf, JlatR = FyAxR * p.hrcR / p.tr;
    const FxS = ms * ax;
    const anti = FxS < 0 ? p.antiDive : p.antiSquat;
    const Jlong = anti * FxS * c.hs / p.L;
    Ju[0] = -JlatF - Jlong / 2; Ju[1] = JlatF - Jlong / 2;
    Ju[2] = -JlatR + Jlong / 2; Ju[3] = JlatR + Jlong / 2;
    const muF = p.mu[0] + p.mu[1], muR = p.mu[2] + p.mu[3];
    const dUlatF = muF * ay * p.R[0] / p.tf, dUlatR = muR * ay * p.R[2] / p.tr;
    const dUlong = (muF + muR) * ax * p.R[0] / p.L / 2;
    Fu[0] = -dUlatF - dUlong; Fu[1] = dUlatF - dUlong; Fu[2] = -dUlatR + dUlong; Fu[3] = dUlatR + dUlong;

    // ecuaciones de la masa suspendida
    let Fz_b = 0, Mth = 0, Mph = 0;
    for (let i = 0; i < 4; i++) {
      const Fb = Fsus[i] + Ju[i];
      Fz_b += Fb; Mth += -c.xi[i] * Fb; Mph += c.yi[i] * Fb;
    }
    Fz_b += -Faf - Far + FpF + FpR;
    Mth += p.a * Faf - p.b * Far - p.a * FpF + p.b * FpR - c.hs * FxS;
    Mph += c.hs * ms * ay + ms * G * (c.hs - c.hra) * this.ph;
    const zbdd = Fz_b / ms, thdd = Mth / p.Iyy, phdd = Mph / p.Ixx;

    // masas no suspendidas
    for (let i = 0; i < 4; i++) {
      const Fs = c.Fs0[i] + Fsus[i];
      const acc = (this.Fz[i] - Fs - Ju[i] - Fu[i] - p.mu[i] * G) / p.mu[i];
      this.zud[i] += acc * dt;
      this.zu[i] += this.zud[i] * dt;
    }

    // integración (semi-implícita)
    this.u += du * dt; this.v += dv * dt; this.r += dr * dt;
    this.x += (this.u * cpsi - this.v * spsi) * dt;
    this.y += (this.u * spsi + this.v * cpsi) * dt;
    this.psi += this.r * dt;
    this.zbd += zbdd * dt; this.thd += thdd * dt; this.phd += phdd * dt;
    this.zb += this.zbd * dt; this.th += this.thd * dt; this.ph += this.phd * dt;

    // --- tren de potencia ---
    this.updateGear(dt, inp);
    const ratio = totalRatio(p, this.gear);
    const wm = (this.w[2] + this.w[3]) / 2;
    const rpm = wm * ratio / RPM2RAD;
    let Te = engineTorque(p.engine, rpm, this.shiftT > 0 ? 0 : this.throttle);
    if (this.shiftT > 0 && Te > 0) Te = 0;
    const Tin = Te * ratio * (Te > 0 ? p.driveEff : 1);
    const Tc = lsdTransfer(c, Tin, this.w[2], this.w[3]);
    this.Tdrive = Tin; this.Tlsd = Tc;
    const Ieng = p.engine.inertia * ratio * ratio / 2;

    // --- giro de ruedas (semi-implícito) ---
    for (let i = 0; i < 4; i++) {
      const R = p.R[i];
      const I = p.Iw[i] + (i >= 2 ? Ieng : 0);
      const Td = i === 2 ? Tin / 2 - Tc : i === 3 ? Tin / 2 + Tc : 0;
      const den = Math.max(Math.abs(this.vxW[i]), VLOW);
      const h = dt * R * R * this.kStiff[i] / (I * den);
      const k = dt / (I * (1 + h));
      let wt = this.w[i] + k * (Td - R * this.FxW[i]);
      const Tf = this.brake * c.brakeT[i] + c.crr[i] * this.Fz[i] * R * surf.rr; // fricción (freno + rodadura)
      const dw = k * Tf;
      if (wt > dw) wt -= dw; else if (wt < -dw) wt += dw; else wt = 0;
      this.w[i] = wt;
      this.wheelAngle[i] = (this.wheelAngle[i] + wt * dt) % (2 * Math.PI);
    }

    // --- salidas ---
    this.ax = ax; this.ay = ay;
    this.rpm = rpm; this.rhF = rhF; this.rhR = rhR;
    this.downF = Faf; this.downR = Far; this.drag = D;
    this.aeroBalance = ae.balance; this.clA = ae.clA; this.cdA = ae.cdA;
    this.plankF = FpF; this.plankR = FpR;
    this.time += dt;
    this.odo += Math.hypot(this.u, this.v) * dt;
  }

  updateGear(dt, inp) {
    const p = this.car.p;
    if (this.shiftT > 0) this.shiftT -= dt;
    if (this.shiftCool > 0) this.shiftCool -= dt;
    const n = p.gears.length;
    const wm = (this.w[2] + this.w[3]) / 2;
    const rpmOf = g => wm * totalRatio(p, g) / RPM2RAD;
    const shift = g => { this.gear = g; this.shiftT = p.shiftTime; this.shiftCool = 0.25; };
    if (inp.autoShift !== false) {
      if (this.shiftCool > 0) return;
      const rpm = rpmOf(this.gear);
      if (rpm > p.engine.upshift && this.gear < n) shift(this.gear + 1);
      else if (this.gear > 1 && rpmOf(this.gear - 1) < 9700) shift(this.gear - 1);
    } else {
      if (inp.shiftUp && this.gear < n && this.shiftCool <= 0) shift(this.gear + 1);
      if (inp.shiftDown && this.gear > 1 && this.shiftCool <= 0 && rpmOf(this.gear - 1) < p.engine.limiter) shift(this.gear - 1);
    }
  }

  /** Copia del estado para interpolación/serialización. */
  snapshot() {
    return {
      x: this.x, y: this.y, psi: this.psi, u: this.u, v: this.v, r: this.r,
      zb: this.zb, th: this.th, ph: this.ph, steer: this.steer,
      zu: Array.from(this.zu), wheelAngle: Array.from(this.wheelAngle),
    };
  }
}
