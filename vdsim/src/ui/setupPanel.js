// Panel de setup: deslizadores agrupados, presets y métricas derivadas en vivo.
import { SETUP_DEFS, PRESETS, defaultSetup, clampSetup } from '../physics/setup.js';
import { el } from './dom.js';
import { infoIcon } from './tooltip.js';

export class SetupPanel {
  constructor(root, setup, { onChange }) {
    this.root = root; this.setup = { ...setup }; this.onChange = onChange;
    this.inputs = {};
    this.groupBoxes = {};
    this.build();
  }

  build() {
    const r = this.root;
    r.innerHTML = '';
    const presets = el('div', { class: 'row gap wrap' },
      el('span', { class: 'muted' }, 'Presets:'),
      ...Object.keys(PRESETS).map(name => el('button', { class: 'btn sm', onclick: () => this.applyPreset(name) }, name)),
      el('button', { class: 'btn sm ghost', title: 'Volver al setup por defecto', onclick: () => this.set(defaultSetup(), 'reset') }, 'Restablecer'),
    );
    r.append(presets);
    this.summary = el('div', { class: 'setup-summary' });
    r.append(this.summary);
    const groups = {};
    for (const d of SETUP_DEFS) (groups[d.group] ||= []).push(d);
    for (const [g, defs] of Object.entries(groups)) {
      const box = el('fieldset', { class: 'group' }, el('legend', {}, g));
      this.groupBoxes[g] = box;
      for (const d of defs) {
        const val = el('span', { class: 'val mono' });
        const input = el('input', { type: 'range', min: d.min, max: d.max, step: d.step, value: this.setup[d.key], 'data-key': d.key, 'aria-label': d.label });
        const minus = el('button', { class: 'btn xs', 'aria-label': `Bajar ${d.label}`, onclick: () => this.nudge(d, -1) }, '−');
        const plus = el('button', { class: 'btn xs', 'aria-label': `Subir ${d.label}`, onclick: () => this.nudge(d, 1) }, '+');
        input.addEventListener('input', () => { this.setup[d.key] = +input.value; this.refreshVal(d); });
        input.addEventListener('change', () => this.commit(d.key));
        const label = el('span', { class: 'slabel' }, el('span', { class: 'slabel-text' }, d.label));
        if (d.tip) label.append(infoIcon(d.tip, `Rango ${d.min}–${d.max} ${d.unit} · por defecto ${d.def} ${d.unit}`, d.label));
        const row = el('div', { class: 'srow' }, label, minus, input, plus, val);
        this.inputs[d.key] = { input, val, d, row };
        box.append(row);
        this.refreshVal(d);
      }
      r.append(box);
    }
    r.append(el('p', { class: 'muted small' }, 'Cada cambio se aplica al instante a la física (el coche sigue en pista). Mira la pestaña «¿Por qué?» para la explicación y haz una vuelta para validarlo en la telemetría.'));
    this.prev = { ...this.setup };
  }

  refreshVal(d) {
    const v = this.setup[d.key];
    const { val, row } = this.inputs[d.key];
    val.textContent = `${d.step < 1 ? (+v).toFixed(d.step < 0.1 ? 2 : 1) : v} ${d.unit}`;
    row.classList.toggle('changed', Math.abs(v - d.def) > 1e-9);
  }

  nudge(d, dir) {
    this.setup[d.key] = Math.min(d.max, Math.max(d.min, +(this.setup[d.key] + dir * d.step).toFixed(4)));
    this.inputs[d.key].input.value = this.setup[d.key];
    this.refreshVal(d);
    this.commit(d.key);
  }

  commit(key) {
    const next = clampSetup(this.setup);
    const prev = this.prev;
    this.setup = next; this.prev = { ...next };
    this.onChange(next, prev, key);
  }

  applyPreset(name) {
    // los alerones importados de AeroLab se conservan (los presets solo tocan parámetros del setup)
    this.set({ ...defaultSetup(), ...(this.setup.aeroKit ? { aeroKit: this.setup.aeroKit } : {}), ...PRESETS[name] }, name);
  }

  /** Bloquea parámetros que no tienen efecto (p. ej. el ángulo de un alerón sustituido por uno de AeroLab). */
  setLocks(locks) {
    for (const [key, { input, row }] of Object.entries(this.inputs)) {
      const why = locks[key];
      input.disabled = !!why;
      row.querySelectorAll('button.btn.xs').forEach(b => { b.disabled = !!why; });
      row.classList.toggle('locked', !!why);
      row.title = why || '';
    }
  }

  /** Fija un setup completo desde fuera (preset, optimizador...). */
  set(setup, reason = 'external') {
    const prev = this.prev || this.setup;
    this.setup = clampSetup(setup);
    for (const d of SETUP_DEFS) { this.inputs[d.key].input.value = this.setup[d.key]; this.refreshVal(d); }
    this.prev = { ...this.setup };
    this.onChange(this.setup, prev, reason);
  }

  setSummary(html) { this.summary.innerHTML = html; }
}
