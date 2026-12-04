// Panel del optimizador: algoritmo genético con N Web Workers en paralelo y gráfica de convergencia en vivo.
import { SETUP_DEFS } from '../physics/setup.js';
import { GeneticOptimizer } from '../optimizer/ga.js';
import { el, fmtLap, fmtDelta } from './dom.js';
import { infoIcon } from './tooltip.js';
import { setupCanvas, css } from './charts.js';

export class OptimizerPanel {
  constructor(root, { getSetup, onApply, getPlan = () => null }) {
    this.root = root; this.getSetup = getSetup; this.onApply = onApply; this.getPlan = getPlan;
    this.workers = []; this.running = false; this.ga = null;
    this.build();
  }

  build() {
    const r = this.root;
    r.innerHTML = '';
    const nCores = Math.max(1, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
    this.checks = {};
    const groups = {};
    for (const d of SETUP_DEFS) (groups[d.group] ||= []).push(d);
    const paramBox = el('div', { class: 'opt-params' });
    for (const [g, defs] of Object.entries(groups)) {
      paramBox.append(el('div', { class: 'opt-group' }, el('b', {}, g),
        ...defs.map(d => {
          const cb = el('input', { type: 'checkbox', checked: true, id: 'opt_' + d.key });
          this.checks[d.key] = cb;
          return el('label', { class: 'opt-check', for: 'opt_' + d.key }, cb, d.label);
        })));
    }
    this.pop = el('input', { type: 'number', min: 6, max: 40, value: 14, class: 'num' });
    this.gens = el('input', { type: 'number', min: 1, max: 60, value: 12, class: 'num' });
    this.nw = el('input', { type: 'number', min: 1, max: 16, value: nCores, class: 'num' });
    this.startBtn = el('button', { class: 'btn primary', onclick: () => (this.running ? this.stop() : this.start()) }, 'Iniciar optimización');
    this.status = el('div', { class: 'opt-status mono' }, 'Parado.');
    this.canvas = el('canvas', { class: 'opt-chart', 'aria-label': 'Convergencia del optimizador' });
    this.bestBox = el('div', { class: 'opt-best' });
    r.append(
      el('p', { class: 'muted small' }, 'Algoritmo genético (torneo, cruce BLX-α, mutación gaussiana decreciente, elitismo). Cada individuo es una vuelta lanzada completa a 1 kHz con el piloto automático y el perfil de velocidad recalculado para ese setup. Las vueltas con trompo o fuera de pista se penalizan. Usa la trazada y los ajustes por curva actuales (pestañas Trazada y Piloto).'),
      paramBox,
      el('div', { class: 'row gap wrap' },
        el('label', {}, 'Población ', infoIcon('Cuántos setups distintos se prueban en cada ronda. Más población explora mejor, pero cada ronda tarda más.'), ' ', this.pop),
        el('label', {}, 'Generaciones ', infoIcon('Número de rondas. En cada una los mejores setups se combinan y mutan para crear los siguientes.'), ' ', this.gens),
        el('label', {}, 'Workers ', infoIcon('Vueltas que se simulan a la vez, una por núcleo del procesador. Más workers acaban antes, pero cargan más el equipo.'), ' ', this.nw)),
      el('div', { class: 'row gap' }, this.startBtn,
        el('button', { class: 'btn', onclick: () => this.applyBest() }, 'Aplicar mejor setup')),
      this.status, this.canvas, this.bestBox);
  }

  async start() {
    // con un alerón de AeroLab montado, su ángulo no tiene efecto: no se optimiza
    const kit = this.getSetup().aeroKit || {};
    const keys = SETUP_DEFS.map(d => d.key).filter(k => this.checks[k].checked && !(k === 'frontWing' && kit.front) && !(k === 'rearWing' && kit.rear));
    if (!keys.length) { this.status.textContent = 'Selecciona al menos un parámetro.'; return; }
    this.base = { ...this.getSetup() };
    this.ga = new GeneticOptimizer(this.base, keys, { popSize: +this.pop.value || 14, seed: Date.now() & 0xffff });
    this.maxGen = +this.gens.value || 12;
    this.running = true; this.startBtn.textContent = 'Detener';
    this.t0 = performance.now();
    this.status.textContent = 'Inicializando workers (circuito y trazada)…';
    const n = +this.nw.value || 2;
    this.workers.forEach(w => w.terminate());
    this.workers = [];
    await Promise.all(Array.from({ length: n }, () => new Promise((res, rej) => {
      const w = new Worker(new URL('../optimizer/worker.js', import.meta.url), { type: 'module' });
      w.onmessage = ev => { if (ev.data.type === 'ready') { w.busy = false; res(); } else this.onResult(w, ev.data); };
      w.onerror = e => { this.status.textContent = 'Error en worker: ' + (e.message || e); rej(e); };
      w.postMessage({ type: 'init', plan: this.getPlan() });
      this.workers.push(w);
    })));
    this.baseTime = null;
    this.queue = this.ga.pending();
    this.dispatch();
  }

  dispatch() {
    if (!this.running) return;
    for (const w of this.workers) {
      if (w.busy || !this.queue.length) continue;
      const job = this.queue.shift();
      w.busy = true;
      w.postMessage({ type: 'eval', idx: job.idx, setup: job.setup, id: this.ga.generation });
    }
    this.draw();
  }

  onResult(w, msg) {
    w.busy = false;
    if (!this.running || msg.id !== this.ga.generation) { this.dispatch(); return; }
    this.ga.report(msg.idx, msg.setup, msg.res);
    if (this.baseTime == null && msg.idx === 0) this.baseTime = msg.res.time;
    if (this.ga.generationDone()) {
      this.ga.evolve();
      if (this.ga.generation >= this.maxGen) { this.finish(); return; }
      this.queue = this.ga.pending();
      if (this.ga.generationDone()) { this.ga.evolve(); this.queue = this.ga.pending(); }
    }
    this.updateStatus();
    this.dispatch();
  }

  updateStatus() {
    const ga = this.ga, b = ga.best;
    const el_ = ((performance.now() - this.t0) / 1000).toFixed(0);
    const gain = this.baseTime && b ? b.time - this.baseTime : NaN;
    this.status.textContent = `Generación ${Math.min(ga.generation + 1, this.maxGen)}/${this.maxGen} · ${ga.all.length} vueltas evaluadas · ${el_} s` +
      (b ? ` · mejor ${fmtLap(b.time)} (${fmtDelta(gain)} s vs setup actual)` : '');
    this.renderBest();
  }

  finish() {
    this.running = false; this.startBtn.textContent = 'Iniciar optimización';
    this.workers.forEach(w => w.terminate()); this.workers = [];
    this.updateStatus();
    this.status.textContent = 'Terminado. ' + this.status.textContent;
    this.draw();
  }
  stop() { this.finish(); this.status.textContent = 'Detenido por el usuario. ' + this.status.textContent.replace('Terminado. ', ''); }

  applyBest() { if (this.ga && this.ga.best) this.onApply(this.ga.best.setup); }

  renderBest() {
    const b = this.ga && this.ga.best;
    if (!b) return;
    const rows = SETUP_DEFS.map(d => {
      const a = this.base[d.key], v = b.setup[d.key];
      return el('tr', { class: Math.abs(a - v) > 1e-9 ? 'chg' : '' }, el('td', {}, d.label), el('td', { class: 'mono' }, `${a}`), el('td', { class: 'mono hl' }, `${v}`), el('td', { class: 'muted' }, d.unit));
    });
    this.bestBox.innerHTML = '';
    this.bestBox.append(el('table', { class: 'metrics' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Parámetro'), el('th', {}, 'Actual'), el('th', {}, 'Mejor'), el('th', {}, ''))),
      el('tbody', {}, ...rows)));
  }

  draw() {
    const cv = this.canvas;
    if (!cv.clientWidth || !this.ga) return;
    const { ctx, w, h } = setupCanvas(cv);
    ctx.fillStyle = css('--chart-bg') || '#0b0f14'; ctx.fillRect(0, 0, w, h);
    const all = this.ga.all.filter(r => r.cost < 199), hist = this.ga.history;
    if (!all.length) return;
    const L = 52, R = w - 10, T = 16, B = h - 22;
    let lo = Infinity, hi = -Infinity;
    for (const r of all) { lo = Math.min(lo, r.cost); hi = Math.max(hi, r.cost); }
    hi = Math.min(hi, lo + 4); lo -= 0.05; hi += 0.05;
    const G = Math.max(this.maxGen, 2);
    const X = g => L + g / (G - 1) * (R - L), Y = c => B - (Math.min(c, hi) - lo) / (hi - lo) * (B - T);
    ctx.strokeStyle = css('--chart-grid'); ctx.strokeRect(L + 0.5, T + 0.5, R - L, B - T);
    ctx.fillStyle = css('--muted'); ctx.font = '10px ui-monospace, Consolas, monospace'; ctx.textAlign = 'right';
    for (let k = 0; k <= 4; k++) { const c = lo + (hi - lo) * k / 4; ctx.fillText(c.toFixed(2) + ' s', L - 4, Y(c) + 3); }
    ctx.textAlign = 'center';
    for (let g = 0; g < G; g += Math.max(1, Math.round(G / 8))) ctx.fillText(`g${g + 1}`, X(g), h - 6);
    // nube de evaluaciones
    for (const r of all) { ctx.fillStyle = r.valid ? '#4e9fff88' : '#ff6b6b88'; ctx.fillRect(X(r.gen) - 2 + ((r.cost * 1000) % 5) - 2, Y(r.cost) - 2, 4, 4); }
    // mejor por generación (acumulado)
    let best = Infinity;
    ctx.strokeStyle = '#34d399'; ctx.lineWidth = 2; ctx.beginPath();
    for (let g = 0; g <= this.ga.generation && g < G; g++) {
      const inG = all.filter(r => r.gen === g);
      if (!inG.length) continue;
      best = Math.min(best, ...inG.map(r => r.cost));
      g === 0 ? ctx.moveTo(X(g), Y(best)) : ctx.lineTo(X(g), Y(best));
    }
    ctx.stroke();
    if (this.baseTime) { ctx.strokeStyle = '#f4d35e'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(L, Y(this.baseTime)); ctx.lineTo(R, Y(this.baseTime)); ctx.stroke(); ctx.setLineDash([]); }
    ctx.textAlign = 'left'; ctx.fillStyle = css('--fg');
    ctx.fillText('Cada punto = una vuelta · verde: mejor · amarillo: setup inicial', L + 4, 11);
  }
}
