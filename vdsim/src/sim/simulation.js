// Simulación: vehículo + circuito + piloto (humano o automático) a paso fijo de 1 ms,
// con cronometraje, sectores, límites de pista, detección de trompos y telemetría.

import { buildCar, defaultSetup } from '../physics/setup.js';
import { Vehicle } from '../physics/vehicle.js';
import { Autopilot } from '../ai/autopilot.js';
import { normalizePlan, planKey } from '../ai/driverPlan.js';
import { buildEditedLine } from '../ai/lineEdit.js';
import { LapRecorder } from './telemetry.js';

export const DT = 0.001;

export class Simulation {
  /**
   * @param line  trazada óptima (base); la trazada que se conduce sale de aplicarle plan.handles
   * @param plan  plan de conducción (ajustes por curva + puntos de control), ver driverPlan.js
   */
  constructor({ track, line, setup = defaultSetup(), telemetry = true, push = 0.97, plan = null }) {
    this.track = track;
    this.baseLine = line;
    this.plan = normalizePlan(plan);
    this.planKey = JSON.stringify(this.plan);
    this.line = buildEditedLine(track, line, this.plan.handles);
    this.setup = { ...setup };
    this.car = buildCar(this.setup);
    this.veh = new Vehicle(this.car);
    this.autopilot = new Autopilot(this.line, this.car, { push, track, corners: this.plan.corners });
    this.mode = 'auto';
    this.telemetryOn = telemetry;
    this.recorder = telemetry ? new LapRecorder(track.length, 2) : null;
    this.laps = [];
    this.lapId = 0;
    this.listeners = {};
    this._proj = {}; this._wp = {}; this._surf = {};
    this.hint = -1;
    this.humanInput = { steer: 0, throttle: 0, brake: 0, autoShift: true };
    const self = this;
    this.env = {
      surface(i, X, Y, out) {
        const pr = self.track.project(X, Y, self.hint, self._wp);
        return self.track.surfaceAt(pr.s, pr.n, out);
      },
    };
    this.resetFlying();
  }

  on(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  emit(ev, data) { for (const fn of this.listeners[ev] || []) fn(data); }

  setSetup(setup) {
    this.setup = { ...setup };
    this.car = buildCar(this.setup);
    this.veh.setCar(this.car);
    this.autopilot.setCar(this.car);
    this.lapDirty = true;          // la vuelta en curso mezcla dos setups
  }

  /**
   * Cambia el plan de conducción. Recalcula solo lo necesario: la trazada si cambian los puntos de
   * control y el perfil de velocidad del piloto (las tablas del setup no se tocan).
   * @returns {lineChanged, cornersChanged}
   */
  setPlan(plan) {
    const next = normalizePlan(plan);
    const key = JSON.stringify(next);
    if (key === this.planKey) return { lineChanged: false, cornersChanged: false };
    const lineChanged = JSON.stringify(next.handles) !== JSON.stringify(this.plan.handles);
    const cornersChanged = JSON.stringify(next.corners) !== JSON.stringify(this.plan.corners);
    this.plan = next; this.planKey = key;
    if (lineChanged) {
      this.line = buildEditedLine(this.track, this.baseLine, next.handles);
      this.autopilot.corners = next.corners;
      this.autopilot.setLine(this.line);
    } else if (cornersChanged) this.autopilot.setCorners(next.corners);
    this.lapDirty = true;          // la vuelta en curso mezcla dos planes
    return { lineChanged, cornersChanged };
  }

  /** Coloca el coche sobre la trazada a una distancia dada (en s del centro) con la velocidad del perfil. */
  placeOnLine(sCentre, speedFactor = 1) {
    const line = this.line;
    let best = 0, bd = Infinity;
    for (let i = 0; i < line.N; i++) {
      let d = Math.abs(line.sCentre[i] - this.track.wrapS(sCentre));
      d = Math.min(d, this.track.length - d);
      if (d < bd) { bd = d; best = i; }
    }
    const v = this.autopilot.vRef[best] * speedFactor;
    this.veh.reset(line.x[best], line.y[best], line.heading[best], v);
    this.autopilot.reset();
    this.hint = -1;
    const pr = this.track.project(this.veh.x, this.veh.y, -1, this._proj);
    this.hint = pr.i;
    this.sPrev = pr.s;
  }

  /** Salida lanzada: 400 m antes de meta, a la velocidad del perfil. */
  resetFlying() {
    this.placeOnLine(this.track.length - 400, 1);
    this.lapActive = false; this.lapDirty = false;
    this.lapTime = 0; this.lapDist = 0; this.offTrack = false; this.invalid = false;
    this.sectorTimes = []; this.nextSector = 1;
    this.spun = false;
    if (this.recorder) this.recorder.reset();
  }

  /** Salida parada en parrilla. */
  resetStanding() {
    this.placeOnLine(this.track.length - 60, 0);
    this.lapActive = false; this.lapDirty = false;
    this.lapTime = 0; this.lapDist = 0; this.invalid = false;
    this.sectorTimes = []; this.nextSector = 1; this.spun = false;
    if (this.recorder) this.recorder.reset();
  }

  /** Recupera el coche tras salirse o trompear: lo vuelve a poner en la trazada. */
  recover() {
    const pr = this.track.project(this.veh.x, this.veh.y, this.hint, this._proj);
    this.placeOnLine(pr.s + 20, 0.5);
    this.invalid = true;
    this.spun = false;
  }

  step(dt = DT) {
    const veh = this.veh;
    const inp = this.mode === 'auto' ? this.autopilot.update(veh, dt) : this.humanInput;
    this.lastInput = inp;
    veh.step(dt, inp, this.env);

    const pr = this.track.project(veh.x, veh.y, this.hint, this._proj);
    this.hint = pr.i;
    this.s = pr.s; this.n = pr.n;
    const L = this.track.length;

    // límites de pista: las cuatro ruedas fuera
    const allOut = !veh.onTrack[0] && !veh.onTrack[1] && !veh.onTrack[2] && !veh.onTrack[3];
    this.offTrack = allOut;
    if (allOut && this.lapActive) this.invalid = true;
    // trompo / coche fuera de control
    if (Math.abs(veh.beta) > 1.0 && veh.speed > 3) this.spun = true;
    if (veh.u < -1) this.spun = true;
    if (Math.abs(pr.n) > 40) this.spun = true;

    // cronometraje
    const crossed = this.sPrev > L - 60 && pr.s < 60;
    if (this.lapActive) {
      this.lapTime += dt;
      let d = pr.s;
      if (crossed) d = L;
      if (d >= this.lapDist - 50) this.lapDist = Math.max(this.lapDist, d);
      if (this.recorder) this.recorder.record(this.lapDist, veh, this);
      const sec = this.track.sectors;
      if (this.nextSector < sec.length && this.lapDist >= sec[this.nextSector]) {
        this.sectorTimes.push(this.lapTime);
        this.nextSector++;
      }
    }
    if (crossed) {
      if (this.lapActive && this.lapDist > 0.9 * L) this.completeLap(pr.s, veh);
      this.lapActive = true; this.lapTime = 0; this.lapDist = 0;
      // interpolación del instante de paso
      const frac = pr.s / Math.max(veh.speed * dt, 1e-6);
      this.lapTime = Math.min(dt, frac * dt);
      this.sectorTimes = []; this.nextSector = 1; this.invalid = false; this.lapDirty = false;
      if (this.recorder) { this.recorder.reset(); this.recorder.record(0, veh, this); }
      this.emit('lapstart', {});
    }
    this.sPrev = pr.s;
  }

  completeLap(sNow, veh) {
    // corregir el tiempo al instante exacto de paso por meta
    const over = sNow / Math.max(veh.speed, 1);
    const time = this.lapTime - over;
    const secs = [...this.sectorTimes];
    const lap = {
      id: ++this.lapId,
      time,
      sectors: [secs[0], secs[1] - secs[0], time - secs[1]],
      valid: !this.invalid,
      mixed: this.lapDirty,
      mode: this.mode,
      setup: { ...this.setup },
      plan: this.planKey,
      planInfo: { line: this.plan.handles.length, corners: Object.keys(this.plan.corners).length },
      ds: 2,
      n: this.recorder ? this.recorder.n : 0,
      data: this.recorder ? this.recorder.freeze() : null,
    };
    this.laps.push(lap);
    this.lastLap = lap;
    this.emit('lap', lap);
  }

  /** Avanza n pasos. */
  run(n) { for (let i = 0; i < n; i++) this.step(DT); }

  bestLap() {
    let b = null;
    for (const l of this.laps) if (l.valid && (!b || l.time < b.time)) b = l;
    return b;
  }
}

/**
 * Vuelta lanzada sin interfaz (optimizador y tests). Devuelve {time, valid, reason}.
 */
export function runFlyingLap(track, line, setup, { push = 0.97, maxTime = 200, plan = null, telemetry = false } = {}) {
  const sim = new Simulation({ track, line, setup, telemetry, push, plan });
  let lap = null;
  sim.on('lap', l => { lap = l; });
  const maxSteps = Math.round(maxTime / DT);
  let offCount = 0;
  for (let k = 0; k < maxSteps; k++) {
    sim.step(DT);
    if (sim.offTrack) offCount++;
    if (sim.spun) {
      const done = sim.lapActive ? sim.lapDist / track.length : 0;
      return { time: NaN, valid: false, reason: 'trompo', progress: done };
    }
    if (lap) return { time: lap.time, valid: lap.valid, reason: lap.valid ? 'ok' : 'límites de pista', sectors: lap.sectors, offTime: offCount * DT, lap };
  }
  return { time: NaN, valid: false, reason: 'tiempo máximo', progress: sim.lapDist / track.length };
}
