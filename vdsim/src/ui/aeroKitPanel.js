// Bloque «Alerones de AeroLab» del panel de setup: monta en el coche los alerones enviados desde AeroLab (Ala 3D).
// Los alerones viajan entre módulos por el almacenamiento del navegador (shared/aerokit.js); el montado va en
// setup.aeroKit, así que lo usan la física, el «¿Por qué?», el optimizador y queda registrado en cada vuelta.
import { loadKit, withKit } from '../../../shared/aerokit.js';
export { withKit };
import { frontWingClA, rearWingClA } from '../physics/aero.js';
import { el } from './dom.js';
import { infoIcon } from './tooltip.js';

const f2 = x => x.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
const same = (a, b) => !!a && !!b && a.created === b.created && a.name === b.name;

/** Valores de los alerones de serie en el setup actual (a la altura de referencia), para comparar. */
export function builtinWing(role, setup) {
  if (role === 'front') { const c = frontWingClA(setup.frontWing); return { clA: c, cdA: 0.03 + 0.05 * c * c }; }
  const c = rearWingClA(setup.rearWing);
  return { clA: c, cdA: 0.10 + 0.13 * c * c };
}

export class AeroKitPanel {
  /**
   * @param o.getSetup  setup actual
   * @param o.apply     (setupNuevo, motivo) aplica el setup (pasa por el panel de setup)
   */
  constructor(root, { getSetup, apply }) {
    this.root = root; this.getSetup = getSetup; this.apply = apply;
    window.addEventListener('storage', e => { if (!e.key || e.key.startsWith('suite.aerokit')) this.refresh(); });
    window.addEventListener('focus', () => this.refresh());
    this.refresh();
  }

  refresh() {
    const r = this.root, s = this.getSetup(), stored = loadKit(), mounted = s.aeroKit || {};
    r.innerHTML = '';
    r.append(el('legend', {}, 'Alerones de AeroLab ', infoIcon(
      'Monta en el coche un alerón diseñado en AeroLab (pestaña Ala 3D → «Enviar a VD-Sim»). Sustituye al alerón de serie: su carga y su resistencia salen del método de red de vórtices, y el delantero sigue ganando efecto suelo al bajar el morro. Mientras está montado, el ángulo de ese alerón en el setup no hace nada.',
      'La red de vórtices no tiene viscosidad: no ve la pérdida, y la resistencia de perfil y las placas son estimaciones. Úsalo para comparar alerones, no para cifras exactas.', 'Alerones de AeroLab')));
    for (const role of ['front', 'rear']) {
      const name = role === 'front' ? 'Delantero' : 'Trasero';
      const w = stored[role], m = mounted[role], ref = builtinWing(role, s);
      const row = el('div', { class: 'kit-row' });
      if (m) {
        row.append(el('div', {}, el('b', {}, `${name}: montado `), el('span', { class: 'mono' }, `«${m.name}»`)),
          el('div', { class: 'muted small mono' }, `ClA ${f2(m.design.clA)} · CdA ${f2(m.design.cdA)} m²  (serie: ${f2(ref.clA)} · ${f2(ref.cdA)})`));
        const acts = el('div', { class: 'row gap wrap' }, el('button', { class: 'btn sm', onclick: () => this.apply(withKit(s, role, null), 'aerolab') }, 'Volver al de serie'));
        if (w && !same(w, m)) acts.append(el('button', { class: 'btn sm primary', onclick: () => this.apply(withKit(s, role, w), 'aerolab') }, `Cambiar por «${w.name}»`));
        row.append(acts);
      } else if (w) {
        row.append(el('div', {}, el('b', {}, `${name}: `), 'de serie · disponible ', el('span', { class: 'mono' }, `«${w.name}»`)),
          el('div', { class: 'muted small mono' }, `ClA ${f2(w.design.clA)} · CdA ${f2(w.design.cdA)} m²  (serie: ${f2(ref.clA)} · ${f2(ref.cdA)})`),
          el('div', { class: 'row gap wrap' }, el('button', { class: 'btn sm primary', onclick: () => this.apply(withKit(s, role, w), 'aerolab') }, 'Montar en el coche')));
      } else {
        row.append(el('div', {}, el('b', {}, `${name}: `), 'de serie'),
          el('div', { class: 'muted small' }, 'Aún no has enviado ningún alerón ', role === 'front' ? 'delantero' : 'trasero', ' desde AeroLab.'));
      }
      r.append(row);
    }
    r.append(el('a', { class: 'btn sm ghost', href: '../aerolab/index.html#ala3d' }, 'Diseñar un alerón en AeroLab →'));
  }
}
