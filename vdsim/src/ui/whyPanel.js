// Panel "¿Por qué?": explicación de ingeniería de cada cambio de setup + validación con vueltas reales.
import { explainChange, analyzeSetup } from './explain.js';
import { el, fmtLap, fmtDelta } from './dom.js';

export class WhyPanel {
  constructor(root, { line, track }) {
    this.root = root; this.line = line; this.track = track;
    this.cache = new Map();
    this.history = [];
    this.root.innerHTML = '';
    this.current = el('div', { class: 'why-current' },
      el('p', { class: 'muted' }, 'Cambia cualquier parámetro del setup y aquí aparecerá qué cambia en el comportamiento del coche y por qué: carga en cada eje, balance aerodinámico, transferencia de carga, subviraje/sobreviraje, frenada, tracción y tiempo estimado.'));
    this.validation = el('div', { class: 'why-validation' });
    this.hist = el('div', { class: 'why-history' });
    this.root.append(this.current, this.validation, el('h3', {}, 'Historial de cambios'), this.hist);
  }

  key(s) { return JSON.stringify(s); }
  analysis(s) {
    const k = this.key(s);
    if (!this.cache.has(k)) this.cache.set(k, analyzeSetup(s, this.line, this.drive()));
    return this.cache.get(k);
  }

  drive() { return { track: this.track, corners: this.corners || {} }; }

  /** Trazada y ajustes del piloto con los que se estiman los tiempos (al cambiar, se invalida la caché). */
  setPlan(line, corners) {
    this.line = line; this.corners = corners || {};
    this.cache.clear();
  }

  explain(prev, next, reason) {
    const A = this.analysis(prev);
    const res = explainChange(prev, next, this.line, this.track, { A, drive: this.drive() });
    this.cache.set(this.key(next), res.B);
    if (!res.changes.length) return;
    const dl = res.dLap;
    const card = el('div', { class: 'why-card' },
      el('div', { class: 'why-head' },
        el('span', { class: 'why-title' }, res.headline),
        el('span', { class: 'chip ' + (dl < -0.0005 ? 'good' : dl > 0.0005 ? 'bad' : '') }, `${fmtDelta(dl)} s est.`)),
      el('p', { class: 'verdict' }, res.verdict),
      el('div', { class: 'why-body', html: res.paragraphs.join('') }),
      this.metricTable(res.metrics));
    this.current.innerHTML = '';
    this.current.append(card);
    const h = el('details', { class: 'why-hist-item' },
      el('summary', {}, `${new Date().toLocaleTimeString()} · ${res.headline} · ${fmtDelta(dl)} s`),
      el('div', { class: 'why-body', html: res.paragraphs.join('') }));
    this.hist.prepend(h);
    while (this.hist.children.length > 25) this.hist.lastChild.remove();
    return res;
  }

  metricTable(rows) {
    const t = el('table', { class: 'metrics' },
      el('thead', {}, el('tr', {}, el('th', {}, 'Magnitud'), el('th', {}, 'Antes'), el('th', {}, 'Después'), el('th', {}, ''))));
    const tb = el('tbody');
    for (const [name, a, b, unit] of rows) {
      const na = parseFloat(a), nb = parseFloat(b);
      const changed = a !== b;
      tb.append(el('tr', { class: changed ? 'chg' : '' }, el('td', {}, name), el('td', { class: 'mono' }, a), el('td', { class: 'mono' + (changed ? ' hl' : '') }, b), el('td', { class: 'muted' }, unit)));
    }
    t.append(tb);
    return t;
  }

  /** Validación dinámica: compara dos vueltas reales (por ejemplo antes y después del cambio). */
  validate(lapPrev, lapNew, track) {
    if (!lapPrev || !lapNew || !lapPrev.data || !lapNew.data) return;
    const d = lapNew.time - lapPrev.time;
    const corners = track.corners.map(c => {
      const minIn = lap => {
        let m = Infinity;
        for (let s = c.s - 60; s <= c.s + 60; s += 2) { const i = Math.round(s / lap.ds); if (i >= 0 && i < lap.n) m = Math.min(m, lap.data.speed[i]); }
        return m;
      };
      return { name: c.name, a: minIn(lapPrev), b: minIn(lapNew) };
    }).filter(c => Number.isFinite(c.a) && Number.isFinite(c.b));
    corners.sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a));
    const secs = [0, 1, 2].map(k => lapNew.sectors[k] - lapPrev.sectors[k]);
    this.validation.innerHTML = '';
    this.validation.append(el('div', { class: 'why-card val' },
      el('div', { class: 'why-head' }, el('span', { class: 'why-title' }, `Validación en pista: vuelta ${lapPrev.id} → vuelta ${lapNew.id}`),
        el('span', { class: 'chip ' + (d < 0 ? 'good' : 'bad') }, `${fmtDelta(d)} s`)),
      el('p', {}, `${fmtLap(lapPrev.time)} → ${fmtLap(lapNew.time)}. Sectores: S1 ${fmtDelta(secs[0])} · S2 ${fmtDelta(secs[1])} · S3 ${fmtDelta(secs[2])} s.`),
      el('p', {}, 'Velocidad mínima en las curvas que más cambian: ' + corners.slice(0, 4).map(c => `${c.name} ${c.a.toFixed(0)} → ${c.b.toFixed(0)} km/h`).join(' · ') + '.'),
      el('p', { class: 'muted small' }, 'Compara ambas vueltas en la telemetría (A/B) para ver dónde nace la diferencia: deriva delantera vs trasera, carga por rueda y downforce.')));
  }
}
