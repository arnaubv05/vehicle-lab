// Barridos paramétricos: cambia un parámetro, espera el transitorio, promedia y pasa al siguiente.

export const SWEEPABLE = {
  airfoil: [
    { key: 'alpha', label: 'Ángulo de ataque α (°)', from: -4, to: 16, n: 9 },
    { key: 'hc', label: 'Altura al suelo h/c', from: 0.05, to: 1.0, n: 8, needsGround: true },
  ],
  multi: [
    { key: 'alpha', label: 'Ángulo de ataque α (°)', from: -2, to: 14, n: 9 },
    { key: 'flapAngle', label: 'Ángulo del flap δ (°)', from: 5, to: 40, n: 8 },
    { key: 'gap', label: 'Gap (fracción de c)', from: 0.005, to: 0.05, n: 7 },
    { key: 'hc', label: 'Altura al suelo h/c', from: 0.08, to: 1.0, n: 8, needsGround: true },
  ],
  car: [
    { key: 'ride', label: 'Altura del fondo (rake constante, mm)', from: 5, to: 90, n: 7 },
    { key: 'diffAngle', label: 'Ángulo del difusor (°)', from: 4, to: 24, n: 6 },
    { key: 'rearAngle', label: 'Ángulo alerón trasero (°)', from: 0, to: 20, n: 6 },
  ],
  cylinder: [{ key: 'spin', label: 'Giro ωR/U', from: 0, to: 2.5, n: 6 }],
  draw: [],
  model: [
    { key: 'ride', label: 'Altura sobre el suelo (mm)', from: 10, to: 150, n: 7, needsGround: true },
    { key: 'pos', label: 'Posición del corte (m)', from: -0.15, to: 0.15, n: 7 },
  ],
};

export class Sweep {
  /**
   * @param {object} o  { key, values, apply(value), settleSteps, avgSteps, label }
   */
  constructor(o) {
    Object.assign(this, o);
    this.i = -1; this.results = []; this.phaseStart = 0; this.done = false; this.running = true;
  }

  /** Llamar en cada fotograma con el paso actual y una función que devuelve la estadística actual. */
  update(step, getStats) {
    if (!this.running || this.done) return;
    if (this.i < 0 || step - this.phaseStart >= this.settleSteps + this.avgSteps) {
      if (this.i >= 0) {
        const st = getStats();
        this.results.push({ x: this.values[this.i], cl: st.cl, cd: st.cd, cm: st.cm, cl2: st.cl2, St: st.periodic ? st.St : NaN, clAmp: st.clAmp, extra: this.extra ? this.extra() : null });
      }
      this.i++;
      if (this.i >= this.values.length) { this.done = true; this.running = false; if (this.onDone) this.onDone(this); return; }
      this.apply(this.values[this.i]);
      this.phaseStart = step;
    }
  }

  progress(step) {
    if (this.done) return 1;
    const per = this.settleSteps + this.avgSteps;
    return Math.min(1, (Math.max(0, this.i) + Math.min(1, (step - this.phaseStart) / per)) / this.values.length);
  }

  stop() { this.running = false; }
}

export function linspace(a, b, n) {
  if (n <= 1) return [a];
  return Array.from({ length: n }, (_, k) => +(a + (b - a) * k / (n - 1)).toFixed(4));
}
