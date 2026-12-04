// Lista de vueltas: tiempos, sectores, selección A/B para la telemetría y exportación CSV.
import { el, fmtLap } from './dom.js';
import { SETUP_DEFS } from '../physics/setup.js';
import { CHANNELS } from '../sim/telemetry.js';

const SHORT = { frontWing: 'FW', rearWing: 'RW', rideF: 'hF', rideR: 'hR', springF: 'kF', springR: 'kR', arbF: 'ArbF', arbR: 'ArbR', pressF: 'pF', pressR: 'pR', brakeBias: 'BB', diffPower: 'DifP', diffCoast: 'DifC', diffPreload: 'DifPre' };

export class LapsPanel {
  constructor(root, { onSelect, onDelete }) {
    this.root = root; this.onSelect = onSelect; this.onDelete = onDelete;
    this.root.innerHTML = '';
    this.table = el('table', { class: 'laps' });
    this.root.append(
      el('p', { class: 'muted small' }, 'Elige qué vuelta se muestra como A (trazo continuo) y B (discontinuo) en la telemetría. Las vueltas con setup o plan cambiado a mitad se marcan con *. La columna Setup indica también si la vuelta usó una trazada editada o ajustes del piloto por curva.'),
      this.table,
      el('div', { class: 'row gap' },
        el('button', { class: 'btn sm', onclick: () => this.exportCSV() }, 'Exportar vuelta A (CSV)'),
        el('button', { class: 'btn sm', onclick: e => this.copyCSV(e.currentTarget) }, 'Copiar vuelta A (CSV)')));
    this.laps = []; this.A = null; this.B = null;
  }

  update(laps, A, B) {
    this.laps = laps; this.A = A; this.B = B;
    const best = laps.filter(l => l.valid).reduce((b, l) => (!b || l.time < b.time ? l : b), null);
    const t = this.table;
    t.innerHTML = '';
    t.append(el('thead', {}, el('tr', {}, ...['#', 'Tiempo', 'S1', 'S2', 'S3', 'Modo', 'Setup', 'A', 'B', ''].map(h => el('th', {}, h)))));
    const tb = el('tbody');
    for (const l of [...laps].reverse()) {
      const setupTxt = SETUP_DEFS.filter(d => Math.abs(l.setup[d.key] - d.def) > 1e-9).map(d => `${SHORT[d.key]} ${l.setup[d.key]}`).join(', ') || 'base';
      // plan de conducción con el que se hizo la vuelta (trazada editada / ajustes del piloto por curva)
      const pi = l.planInfo || {};
      const planTxt = [pi.line ? `trazada (${pi.line} pts)` : '', pi.corners ? `piloto (${pi.corners} curvas)` : ''].filter(Boolean).join(', ');
      // alerones importados de AeroLab
      const kit = l.setup.aeroKit || {};
      const kitTxt = [kit.front ? `AeroLab del. «${kit.front.name}»` : '', kit.rear ? `AeroLab tras. «${kit.rear.name}»` : ''].filter(Boolean).join(', ');
      const diff = [setupTxt === 'base' && kitTxt ? '' : setupTxt, kitTxt, planTxt].filter(Boolean).join(' · ');
      tb.append(el('tr', { class: (l === best ? 'best ' : '') + (!l.valid ? 'invalid ' : '') },
        el('td', {}, l.id),
        el('td', { class: 'mono' }, fmtLap(l.time) + (l.valid ? '' : ' ✗') + (l.mixed ? ' *' : '')),
        ...l.sectors.map(s => el('td', { class: 'mono' }, Number.isFinite(s) ? s.toFixed(2) : '—')),
        el('td', {}, l.mode === 'auto' ? 'Auto' : 'Manual'),
        el('td', { class: 'small', title: diff }, diff.length > 28 ? diff.slice(0, 27) + '…' : diff),
        el('td', {}, el('input', { type: 'radio', name: 'lapA', checked: A === l, onchange: () => this.onSelect('A', l), 'aria-label': `Vuelta ${l.id} como A` })),
        el('td', {}, el('input', { type: 'radio', name: 'lapB', checked: B === l, onchange: () => this.onSelect('B', l), 'aria-label': `Vuelta ${l.id} como B` })),
        el('td', {}, el('button', { class: 'btn xs ghost', title: 'Borrar vuelta', onclick: () => this.onDelete(l) }, '✕'))));
    }
    if (!laps.length) tb.append(el('tr', {}, el('td', { colspan: 10, class: 'muted' }, 'Aún no hay vueltas completas. La primera vuelta lanzada empieza al cruzar la meta.')));
    t.append(tb);
  }

  csv() {
    const l = this.A;
    if (!l || !l.data) return null;
    const keys = CHANNELS.map(c => c.key);
    let csv = 'dist_m,' + CHANNELS.map(c => `${c.key}_${c.unit.replace(/[^a-zA-Z%/]/g, '')}`).join(',') + '\n';
    for (let i = 0; i < l.n; i++) csv += (i * l.ds) + ',' + keys.map(k => +l.data[k][i].toFixed(4)).join(',') + '\n';
    return csv;
  }

  /** Copia la vuelta A al portapapeles (funciona también donde las descargas están bloqueadas). */
  copyCSV(btn) {
    const csv = this.csv();
    const label = btn.textContent;
    const done = msg => { btn.textContent = msg; setTimeout(() => { btn.textContent = label; }, 1800); };
    if (!csv) { done('Elige una vuelta A'); return; }
    navigator.clipboard.writeText(csv).then(() => done('Copiado'), () => done('No se pudo copiar'));
  }

  exportCSV() {
    const l = this.A;
    const csv = this.csv();
    if (!csv) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
    a.download = `vuelta_${l.id}_${l.time.toFixed(3)}.csv`;
    a.click();
  }
}
