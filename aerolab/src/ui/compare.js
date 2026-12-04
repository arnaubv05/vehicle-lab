// Instantáneas: imagen del campo + parámetros + resultados medios, para comparar configuraciones.
import { el, fmt, sgn } from './dom.js';
import { CASES } from '../geometry/shapes.js';

export class ComparePanel {
  constructor(root, app) {
    this.root = root; this.app = app;
    this.snaps = []; this.ref = null; this.n = 0;
    this.render();
  }

  save() {
    const s = this.app.snapshot();
    s.id = ++this.n;
    s.name = `${this.n}. ${CASES[s.kind].short} · ${this.app.paramSummary()}`;
    this.snaps.push(s);
    if (!this.ref || this.ref.kind !== s.kind) this.ref = s;
    this.app.onRefChanged(this.ref);
    this.render();
    return s;
  }

  setRef(s) { this.ref = s; this.app.onRefChanged(s); this.render(); }

  remove(s) {
    this.snaps = this.snaps.filter(q => q !== s);
    if (this.ref === s) { this.ref = null; this.app.onRefChanged(null); }
    this.render();
  }

  render() {
    const r = this.root;
    r.innerHTML = '';
    r.append(
      el('h3', {}, 'Instantáneas'),
      el('p', { class: 'muted small' }, 'Guarda el estado actual (imagen del campo, parámetros y coeficientes medios), cambia algo y compara. La referencia aparece discontinua en las gráficas y la pestaña ¿Por qué? explica la diferencia.'),
      el('div', { class: 'row gap' },
        el('button', { class: 'btn primary', onclick: () => this.save() }, 'Guardar instantánea'),
        el('button', { class: 'btn', onclick: () => this.renderPair(true) }, 'Actualizar imagen actual')),
    );
    const list = el('div', { class: 'snaps' });
    if (!this.snaps.length) list.append(el('p', { class: 'muted small' }, 'Todavía no hay instantáneas.'));
    for (const s of [...this.snaps].reverse()) {
      list.append(el('div', { class: 'snap' + (s === this.ref ? ' ref' : '') },
        el('img', { src: s.thumb, alt: '' }),
        el('div', { class: 't' }, el('div', {}, s.name), el('div', { class: 'muted mono' },
          `Cl ${fmt(s.results.cl)} · Cd ${fmt(s.results.cd, 4)}${Number.isFinite(s.results.St) ? ` · St ${fmt(s.results.St)}` : ''}${s.results.settled ? '' : ' · (sin asentar)'}`)),
        el('div', { class: 'row gap' },
          el('button', { class: 'btn xs', title: 'Usar como referencia', onclick: () => this.setRef(s), disabled: s === this.ref }, s === this.ref ? 'Ref.' : 'Usar'),
          el('button', { class: 'btn xs ghost', title: 'Borrar', onclick: () => this.remove(s) }, '✕'))));
    }
    r.append(list);
    this.pairBox = el('div', { class: 'pair' });
    r.append(el('h3', {}, 'Lado a lado'), this.pairBox);
    this.tableBox = el('div');
    r.append(this.tableBox);
    this.renderPair(false);
  }

  renderPair(capture) {
    if (!this.pairBox) return;
    if (capture || !this.curImg) this.curImg = this.app.captureImage(560);
    this.pairBox.innerHTML = '';
    if (this.ref) this.pairBox.append(el('figure', {}, el('img', { src: this.ref.image, alt: 'Referencia' }), el('figcaption', {}, 'Referencia: ' + this.ref.name)));
    this.pairBox.append(el('figure', {}, el('img', { src: this.curImg, alt: 'Actual' }), el('figcaption', {}, 'Actual (pulsa «Actualizar imagen actual» para refrescar)')));
    this.renderTable();
  }

  renderTable() {
    if (!this.tableBox) return;
    this.tableBox.innerHTML = '';
    if (!this.ref) return;
    const cur = this.app.currentSummary();
    const R = this.ref.results;
    const rows = [['Cl', 'cl', 3], ['Cd', 'cd', 4], ['Cm', 'cm', 3], ['L/D', 'ld', 2], ['St', 'St', 3], ['Cp mín.', 'cpMin', 2], ['Reparto del.', 'balance', 3]]
      .filter(([, k]) => Number.isFinite(R[k]) || Number.isFinite(cur[k]));
    this.tableBox.append(el('table', { class: 'cmp' },
      el('thead', {}, el('tr', {}, el('th', {}, ''), el('th', {}, 'Ref.'), el('th', {}, 'Actual'), el('th', {}, 'Δ'))),
      el('tbody', {}, ...rows.map(([lab, k, d]) => el('tr', {}, el('td', {}, lab), el('td', {}, fmt(R[k], d)), el('td', {}, fmt(cur[k], d)),
        el('td', { class: cur[k] - R[k] >= 0 ? 'pos' : 'neg' }, sgn(cur[k] - R[k], d)))))));
  }
}
