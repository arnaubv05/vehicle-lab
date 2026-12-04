// Algoritmo genético para optimizar el setup minimizando el tiempo por vuelta.
// Genes normalizados en [0,1] → cuantizados al paso de cada parámetro.
// Selección por torneo, cruce BLX-α, mutación gaussiana con σ decreciente, elitismo.

import { SETUP_DEFS, clampSetup } from '../physics/setup.js';

function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class GeneticOptimizer {
  /**
   * @param baseSetup setup de partida (los parámetros no optimizados se mantienen)
   * @param keys      claves del setup a optimizar
   */
  constructor(baseSetup, keys, { popSize = 16, elite = 2, tournament = 3, blxAlpha = 0.3, sigma0 = 0.18, seed = 12345 } = {}) {
    this.base = { ...baseSetup };
    this.defs = SETUP_DEFS.filter(d => keys.includes(d.key));
    this.popSize = popSize; this.elite = elite; this.tournament = tournament;
    this.blxAlpha = blxAlpha; this.sigma0 = sigma0;
    this.rand = mulberry32(seed);
    this.generation = 0;
    this.cache = new Map();          // clave del setup -> resultado
    this.history = [];               // {gen, best, mean, evals}
    this.all = [];                   // todas las evaluaciones {gen, time, valid, setup}
    this.best = null;
    // población inicial: el setup actual + muestreo por hipercubo latino
    const n = this.defs.length;
    const strata = this.defs.map(() => {
      const idx = Array.from({ length: popSize - 1 }, (_, i) => i);
      for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(this.rand() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]]; }
      return idx;
    });
    this.pop = [this.encode(this.base)];
    for (let k = 0; k < popSize - 1; k++) {
      const g = new Float64Array(n);
      for (let j = 0; j < n; j++) g[j] = (strata[j][k] + this.rand()) / (popSize - 1);
      // mezclar con el setup base para no empezar con setups absurdos
      const b = this.pop[0];
      for (let j = 0; j < n; j++) g[j] = 0.5 * g[j] + 0.5 * b[j] + (this.rand() - 0.5) * 0.2;
      this.pop.push(this.clampGenes(g));
    }
    this.fitness = new Array(popSize).fill(null);
  }

  clampGenes(g) { for (let j = 0; j < g.length; j++) g[j] = Math.min(1, Math.max(0, g[j])); return g; }
  encode(setup) { return Float64Array.from(this.defs.map(d => (setup[d.key] - d.min) / (d.max - d.min))); }
  decode(g) {
    const s = { ...this.base };
    this.defs.forEach((d, j) => { s[d.key] = d.min + g[j] * (d.max - d.min); });
    return clampSetup(s);
  }
  key(setup) { return this.defs.map(d => setup[d.key]).join('|'); }

  /** Coste a minimizar: tiempo por vuelta, con penalización si la vuelta no es válida. */
  static cost(res) {
    if (res.valid && Number.isFinite(res.time)) return res.time;
    if (Number.isFinite(res.time)) return res.time + 5;           // límites de pista
    return 200 + 100 * (1 - (res.progress || 0));                 // trompo / no completa
  }

  /** Individuos de la generación actual pendientes de evaluar: [{idx, setup}] */
  pending() {
    const out = [];
    this.pop.forEach((g, idx) => {
      if (this.fitness[idx] !== null) return;
      const setup = this.decode(g);
      const hit = this.cache.get(this.key(setup));
      if (hit) { this.fitness[idx] = hit.cost; return; }
      out.push({ idx, setup });
    });
    return out;
  }

  report(idx, setup, res) {
    const cost = GeneticOptimizer.cost(res);
    this.fitness[idx] = cost;
    this.cache.set(this.key(setup), { cost, res });
    const rec = { gen: this.generation, time: res.time, cost, valid: res.valid, setup };
    this.all.push(rec);
    if (!this.best || cost < this.best.cost) this.best = { ...rec };
  }

  generationDone() { return this.fitness.every(f => f !== null); }

  /** Cierra la generación actual y produce la siguiente. */
  evolve() {
    const n = this.defs.length;
    const order = this.fitness.map((f, i) => i).sort((a, b) => this.fitness[a] - this.fitness[b]);
    const valid = this.fitness.filter(f => f < 199);
    this.history.push({
      gen: this.generation,
      best: this.fitness[order[0]],
      mean: valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : NaN,
      evals: this.all.length,
    });
    const pick = () => {
      let best = -1;
      for (let k = 0; k < this.tournament; k++) {
        const i = Math.floor(this.rand() * this.popSize);
        if (best < 0 || this.fitness[i] < this.fitness[best]) best = i;
      }
      return this.pop[best];
    };
    const sigma = Math.max(0.03, this.sigma0 * Math.pow(0.82, this.generation));
    const next = [], nextFit = [];
    for (let e = 0; e < this.elite; e++) { next.push(Float64Array.from(this.pop[order[e]])); nextFit.push(this.fitness[order[e]]); }
    while (next.length < this.popSize) {
      const p1 = pick(), p2 = pick();
      const c = new Float64Array(n);
      for (let j = 0; j < n; j++) {
        const lo = Math.min(p1[j], p2[j]), hi = Math.max(p1[j], p2[j]), d = hi - lo;
        c[j] = lo - this.blxAlpha * d + this.rand() * (d * (1 + 2 * this.blxAlpha));
        if (this.rand() < 0.35) {
          // gaussiana (Box-Muller)
          const u = Math.max(1e-9, this.rand()), v = this.rand();
          c[j] += sigma * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
        }
      }
      next.push(this.clampGenes(c)); nextFit.push(null);
    }
    this.pop = next; this.fitness = nextFit;
    this.generation++;
  }
}
