// Síntesis en tiempo real de un V12 de competición (sin muestras grabadas).
//
// Modelo (muestra a muestra):
//  1. Cigüeñal: el ángulo θ se integra a partir del régimen (rpm), que llega a saltos de ~16 ms y aquí se
//     interpola en rampa → tono continuo, sin escalones al cambiar de régimen.
//  2. Encendido: V12 a 60°, 4 tiempos → una explosión cada 60° de cigüeñal (6 por vuelta, orden 6), con el
//     orden de encendido 1-7-5-11-3-9-6-12-2-8-4-10 alternando bancadas. Cada cilindro tiene una pequeña
//     diferencia fija de amplitud y de calado, y cada ciclo una variación aleatoria: eso da la textura
//     (órdenes semienteros débiles) que distingue un motor real de un tono electrónico.
//  3. Escape: cada explosión es un pulso de presión (subida rápida, caída lenta, duración en grados de
//     cigüeñal) que entra en el escape de su bancada. Cada escape es una guía de onda (colector largo +
//     tubo de cola corto) con reflexión en el extremo abierto y pérdidas → resonancias fijas en Hz que
//     colorean los armónicos del motor de forma distinta a cada régimen, como en un escape real.
//     La radiación por el extremo abierto se modela como derivada (realza los agudos).
//  4. Admisión: pulsos más anchos que excitan dos resonancias de la caja de aire, más ruido de aire
//     modulado por los pulsos (el «aullido» de admisión a alto régimen con el acelerador abierto).
//  5. Carga: el acelerador fija la presión de cada explosión (volumen y brillo). En retención quedan pulsos
//     débiles y aparecen petardeos (ruido en el escape) durante unos segundos tras levantar el pie.
//     Corte de encendido en los cambios de marcha (lo marca la física) y en el limitador.
//  6. Salida: silbido mecánico de la distribución por engranajes, ruido aerodinámico con la velocidad,
//     saturación suave dependiente de la carga, filtro de continua y paso bajo.

const TAU = Math.PI * 2;
const FIRING = [1, 7, 5, 11, 3, 9, 6, 12, 2, 8, 4, 10];   // bancada A: 1–6, bancada B: 7–12
export const FIRING_ORDER = FIRING;

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Biquad (fórmulas RBJ): 'bandpass' (ganancia de pico 0 dB), 'lowpass', 'highpass', 'peaking'. */
export class Biquad {
  constructor(type, f, Q, fs, gainDb = 0) {
    const w = TAU * f / fs, c = Math.cos(w), s = Math.sin(w), al = s / (2 * Q), A = Math.pow(10, gainDb / 40);
    let b0, b1, b2, a0, a1, a2;
    if (type === 'bandpass') { b0 = al; b1 = 0; b2 = -al; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    else if (type === 'lowpass') { b0 = (1 - c) / 2; b1 = 1 - c; b2 = (1 - c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    else if (type === 'highpass') { b0 = (1 + c) / 2; b1 = -(1 + c); b2 = (1 + c) / 2; a0 = 1 + al; a1 = -2 * c; a2 = 1 - al; }
    else { b0 = 1 + al * A; b1 = -2 * c; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * c; a2 = 1 - al / A; }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = a1 / a0; this.a2 = a2 / a0;
    this.x1 = this.x2 = this.y1 = this.y2 = 0;
  }
  process(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

/** Filtro de estado variable (TPT): paso bajo cuyo corte puede cambiar sin chasquidos. */
class SVF {
  constructor(fs) { this.fs = fs; this.ic1 = 0; this.ic2 = 0; this.set(2000, 0.8); }
  set(fc, Q) {
    const g = Math.tan(Math.PI * Math.min(fc, this.fs * 0.45) / this.fs), k = 1 / Q;
    this.a1 = 1 / (1 + g * (g + k)); this.a2 = g * this.a1; this.a3 = g * this.a2;
  }
  lp(x) {
    const v3 = x - this.ic2, v1 = this.a1 * this.ic1 + this.a2 * v3, v2 = this.ic2 + this.a2 * this.ic1 + this.a3 * v3;
    this.ic1 = 2 * v1 - this.ic1; this.ic2 = 2 * v2 - this.ic2;
    return v2;
  }
}

/** Tubo con un extremo abierto: retardo de ida y vuelta, reflexión invertida con pérdidas (paso bajo). */
class Waveguide {
  constructor(fs, length, refl, damp, c = 520) {
    this.d = 2 * length / c * fs;                 // muestras de ida y vuelta
    this.size = 1; while (this.size < this.d + 4) this.size <<= 1;
    this.buf = new Float64Array(this.size); this.w = 0;
    this.refl = refl; this.damp = damp; this.lp = 0;
  }
  process(x) {
    const rp = this.w - this.d, i0 = Math.floor(rp), f = rp - i0, m = this.size - 1;
    const yd = this.buf[i0 & m] * (1 - f) + this.buf[(i0 + 1) & m] * f;
    this.lp += this.damp * (yd - this.lp);
    const y = x - this.refl * this.lp;
    this.buf[this.w & m] = y; this.w++;
    return y;
  }
}

/** Pulso de vaciado del cilindro (φ ∈ [0, 1] de su duración): subida rápida, caída lenta, cero en los extremos. */
function blowdown(phi) {
  if (phi <= 0 || phi >= 1) return 0;
  const a = phi / 0.16, q = 1 - phi;
  return a * a * Math.exp(2 * (1 - a)) * q * q;
}
/** Pulso de admisión: campana suave. */
function intakeShape(phi) { if (phi <= 0 || phi >= 1) return 0; const s = Math.sin(Math.PI * phi); return s * s; }

export class V12Synth {
  constructor(fs = 48000, seed = 1207) {
    this.fs = fs;
    const rnd = this.rand = mulberry32(seed);
    this.gauss = () => { let s = 0; for (let k = 0; k < 4; k++) s += rnd(); return (s - 2) * 1.732; };
    this.rpm = 3000; this.rpmStep = 0; this.rampLeft = 0;
    this.load = 0; this.loadTarget = 0;
    this.cut = false; this.speed = 0; this.limiter = 10700;
    this.gain = 0; this.gainTarget = 1;
    this.kLoad = 1 - Math.exp(-1 / (0.025 * fs));
    this.kGain = 1 - Math.exp(-1 / (0.12 * fs));
    // irregularidades fijas de cada cilindro (índice 1..12): llenado, calado del encendido y longitud de su
    // tubo de escape. Son las que crean los órdenes semienteros (la «textura» de un motor real).
    this.cylGain = Array.from({ length: 13 }, () => 1 + 0.12 * (rnd() - 0.5) * 2);
    this.cylOff = Array.from({ length: 13 }, () => (rnd() - 0.5) * 5);     // grados de cigüeñal
    this.cylW = Array.from({ length: 13 }, () => 1 + 0.10 * (rnd() - 0.5) * 2);
    this.theta = 0; this.fi = 0; this.nextBase = 0; this.next = this.cylOff[FIRING[0]];
    this.pulses = [[], []]; this.intake = [];
    // escapes: colector + tubo de cola por bancada. Son casi simétricos (como en un V12 real): así, al sumar
    // las dos bancadas, el orden 3 de cada una se cancela en gran parte y domina el orden 6 del V12.
    this.wg = [
      [new Waveguide(fs, 1.06, 0.45, 0.40), new Waveguide(fs, 0.29, 0.42, 0.30)],
      [new Waveguide(fs, 1.085, 0.45, 0.40), new Waveguide(fs, 0.30, 0.42, 0.30)],
    ];
    this.blockLp = new Biquad('lowpass', 2500, 0.7, fs);   // radiación directa del bloque motor
    this.prevBlk = 0;
    // (tubo de cola de 0,29 m: su primera resonancia, ~450 Hz, no coincide con las del colector —122, 367,
    //  612 Hz—; si coincidieran, sumarían un retumbe exagerado a un régimen concreto)
    this.prevY = [0, 0];
    this.bpIn1 = new Biquad('bandpass', 540, 3.2, fs);
    this.bpIn2 = new Biquad('bandpass', 1750, 4.5, fs);
    this.bpAir = new Biquad('bandpass', 2900, 1.1, fs);
    this.body = [new Biquad('peaking', 170, 0.9, fs, 3.5), new Biquad('peaking', 170, 0.9, fs, 3.5)];
    this.presence = [new Biquad('peaking', 2400, 1.0, fs, 1.5), new Biquad('peaking', 2400, 1.0, fs, 1.5)];
    this.tone = [new SVF(fs), new SVF(fs)];   // brillo según régimen y carga (se actualiza cada 64 muestras)
    this.toneCount = 0;
    this.lpOut = [new Biquad('lowpass', 11500, 0.707, fs), new Biquad('lowpass', 11500, 0.707, fs)];
    this.hpOut = [new Biquad('highpass', 35, 0.707, fs), new Biquad('highpass', 35, 0.707, fs)];
    this.popEnv = [0, 0]; this.popK = [0, 0];
    this.popBp = [new Biquad('bandpass', 900, 1.3, fs), new Biquad('bandpass', 1150, 1.3, fs)];
    this.liftT = 10; this.cutPrev = false;
    this.whinePh = 0;
    this.wind = 0;
    this.preGain = 1.6;           // calibrado para que plena carga a alto régimen sature solo un poco
    this.outGain = 0.82;
    this._ex = new Float64Array(2); this._rad = new Float64Array(2); this._out = new Float64Array(2);
  }

  /**
   * Nuevos objetivos desde la simulación (cada fotograma).
   * @param ramp segundos hasta el siguiente mensaje: el régimen se interpola en rampa durante ese tiempo
   */
  setTarget({ rpm, load = 0, cut = false, speed = 0, ramp = 0.016, active = true, limiter }) {
    const n = Math.max(1, Math.round(Math.min(0.06, Math.max(0.004, ramp)) * this.fs));
    const target = Math.min(13000, Math.max(900, rpm || 0));
    this.rpmStep = (target - this.rpm) / n; this.rampLeft = n;
    this.loadTarget = Math.min(1, Math.max(0, load));
    this.cut = !!cut; this.speed = speed; this.gainTarget = active ? 1 : 0;
    if (limiter) this.limiter = limiter;
  }

  fire() {
    const cyl = FIRING[this.fi], bank = cyl <= 6 ? 0 : 1, rnd = this.rand;
    const load = this.load, rpmN = this.rpm / this.limiter;
    let combust = !this.cut;
    if (this.rpm > this.limiter - 40 && rnd() < 0.6) combust = false;     // limitador de corte
    let a;
    if (combust) a = (0.16 + 0.84 * Math.pow(load, 0.8)) * (0.45 + 0.55 * rpmN) * this.cylGain[cyl] * (1 + 0.05 * this.gauss());
    else a = 0.05 * this.cylGain[cyl];
    // petardeos: en retención a medio/alto régimen, más probables justo después de levantar el pie
    const popP = load < 0.08 && this.rpm > 4200 && this.liftT < 2.5 ? 0.045 * (1 - this.liftT / 2.5) : 0;
    if (rnd() < popP || (!this.cut && this.cutPrev && rnd() < 0.3)) {
      this.popEnv[bank] = 0.6 + 0.9 * rnd();
      this.popK[bank] = Math.exp(-1 / ((0.004 + 0.010 * rnd()) * this.fs));
    }
    this.cutPrev = this.cut;
    this.pulses[bank].push({ start: this.next, w: (68 + 14 * (1 - load)) * this.cylW[cyl], a });
    this.intake.push({ start: this.next + 25, w: 115, a: (0.12 + 0.88 * load) * this.cylGain[cyl] });
    this.fi = (this.fi + 1) % 12;
    this.nextBase += 60;
    this.next = this.nextBase + this.cylOff[FIRING[this.fi]] + 0.25 * this.gauss();
  }

  /** Rellena n muestras de los canales L y R (Float32Array). */
  process(L, R, n) {
    const fs = this.fs, rnd = this.rand;
    for (let s = 0; s < n; s++) {
      if (this.rampLeft > 0) { this.rpm += this.rpmStep; this.rampLeft--; }
      this.load += (this.loadTarget - this.load) * this.kLoad;
      this.gain += (this.gainTarget - this.gain) * this.kGain;
      this.liftT = this.load < 0.08 ? this.liftT + 1 / fs : 0;
      this.theta += this.rpm * 6 / fs;                      // grados de cigüeñal por muestra
      while (this.theta >= this.next) this.fire();
      // evitar que los ángulos crezcan sin límite
      if (this.theta > 720000) {
        const d = 720000;
        this.theta -= d; this.next -= d; this.nextBase -= d;
        for (const b of this.pulses) for (const p of b) p.start -= d;
        for (const p of this.intake) p.start -= d;
      }
      const th = this.theta;
      // excitación de cada escape (arrays preasignados: nada de memoria nueva por muestra)
      const ex = this._ex, rad = this._rad, out = this._out;
      ex[0] = 0; ex[1] = 0;
      for (let b = 0; b < 2; b++) {
        const P = this.pulses[b];
        for (let k = P.length - 1; k >= 0; k--) {
          const phi = (th - P[k].start) / P[k].w;
          if (phi >= 1) { P.splice(k, 1); continue; }
          ex[b] += P[k].a * blowdown(phi);
        }
        if (this.popEnv[b] > 1e-4) {
          ex[b] += this.popBp[b].process(this.popEnv[b] * (rnd() * 2 - 1)) * 2.2;
          this.popEnv[b] *= this.popK[b];
        }
      }
      let inEx = 0;
      for (let k = this.intake.length - 1; k >= 0; k--) {
        const p = this.intake[k], phi = (th - p.start) / p.w;
        if (phi >= 1) { this.intake.splice(k, 1); continue; }
        inEx += p.a * intakeShape(phi);
      }
      // acústica del escape y radiación por el extremo abierto
      for (let b = 0; b < 2; b++) {
        const y = this.wg[b][1].process(this.wg[b][0].process(ex[b]));
        rad[b] = (y - this.prevY[b]) * 1.8 + 0.6 * y;
        this.prevY[b] = y;
      }
      // admisión (resonancias de la caja de aire + aire turbulento modulado por los pulsos)
      const lf = 0.25 + 0.75 * this.load;
      const intake = (this.bpIn1.process(inEx) * 0.9 + this.bpIn2.process(inEx) * 0.5 + this.bpAir.process((rnd() * 2 - 1) * inEx) * 0.22) * lf * (0.4 + 0.6 * this.rpm / this.limiter);
      // brillo: el corte sube con el régimen y con la carga (más presión → más armónicos altos)
      if (--this.toneCount <= 0) {
        this.toneCount = 64;
        const fc = (900 + 0.38 * this.rpm) * (0.8 + 0.4 * this.load);
        this.tone[0].set(fc, 0.8); this.tone[1].set(fc, 0.8);
      }
      // silbido mecánico (distribución por engranajes) y ruido aerodinámico
      this.whinePh += TAU * 23 * this.rpm / 60 / fs;
      if (this.whinePh > TAU) this.whinePh -= TAU;
      const rn = this.rpm / this.limiter;
      const mech = 0.010 * rn * rn * Math.sin(this.whinePh);
      this.wind += 0.05 * ((rnd() * 2 - 1) - this.wind);
      const wind = this.wind * 0.06 * Math.min(1.5, (this.speed / 90) ** 2);
      const drive = 1 + 1.6 * this.load;
      // bloque motor: las explosiones también se oyen directamente (sin pasar por el escape); rellena las
      // antirresonancias del escape para que ningún régimen se quede «hueco»
      const blk0 = this.blockLp.process(ex[0] + ex[1]);
      const blk = (blk0 - this.prevBlk) * 1.2 + 0.25 * blk0;
      this.prevBlk = blk0;
      // cada canal oye sobre todo su bancada, pero las dos (desde detrás del coche llegan ambos escapes)
      out[0] = rad[0] * 0.72 + rad[1] * 0.58 + blk * 0.45 + intake * 0.5 + mech + wind;
      out[1] = rad[1] * 0.72 + rad[0] * 0.58 + blk * 0.45 + intake * 0.5 + mech + wind;
      for (let c = 0; c < 2; c++) {
        let v = this.body[c].process(out[c]);
        v = this.tone[c].lp(v);
        v = this.presence[c].process(v);
        v = Math.tanh(v * this.preGain * drive) / Math.sqrt(drive);
        v = this.hpOut[c].process(v);
        v = this.lpOut[c].process(v);
        out[c] = v * this.outGain * this.gain;
      }
      L[s] = out[0];
      if (R) R[s] = out[1];
    }
  }
}
