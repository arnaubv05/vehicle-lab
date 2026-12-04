// Controles declarativos para los paneles «Caso», «Flujo» y «Vista».
// Cada parámetro lleva `tip`: qué es y qué efecto tiene, en palabras sencillas (icono ⓘ junto a la etiqueta).
import { el } from './dom.js';
import { infoIcon } from './tooltip.js';

/** Etiqueta de un control con su icono ⓘ (si el parámetro tiene explicación). */
function labelEl(spec, id) {
  const lab = el('label', { for: id }, spec.label);
  if (!spec.tip) return lab;
  const extra = spec.type === 'range' || spec.type === 'log' ? `${spec.min}–${spec.max}${spec.unit ? ' ' + spec.unit : ''}` : '';
  return el('span', { class: 'lbl-info' }, lab, infoIcon(spec.tip, extra, spec.label));
}

/**
 * Construye un control. spec: { key, label, type: 'range'|'log'|'select'|'check'|'text', min, max, step,
 * options: [[valor, texto]], unit, hint, tip, digits }
 */
export function control(spec, value, onChange) {
  const id = 'c_' + spec.key + '_' + Math.random().toString(36).slice(2, 7);
  if (spec.type === 'check') {
    const inp = el('input', { type: 'checkbox', id, checked: !!value, onchange: e => onChange(spec.key, e.target.checked) });
    return el('div', { class: 'ctl check' }, inp, labelEl(spec, id), spec.hint ? el('div', { class: 'hint' }, spec.hint) : null);
  }
  if (spec.type === 'select') {
    const sel = el('select', { id, onchange: e => onChange(spec.key, isNaN(+e.target.value) || spec.string ? e.target.value : +e.target.value) },
      ...spec.options.map(([v, t]) => el('option', { value: v, selected: String(v) === String(value) }, t)));
    return el('div', { class: 'ctl' }, labelEl(spec, id), sel, spec.hint ? el('div', { class: 'hint' }, spec.hint) : null);
  }
  if (spec.type === 'text') {
    const inp = el('input', { type: 'text', id, value, maxlength: spec.maxlength || 8, 'aria-label': spec.label });
    inp.addEventListener('change', () => { const v = inp.value.trim(); if (!spec.validate || spec.validate(v)) onChange(spec.key, v); else inp.value = value; });
    return el('div', { class: 'ctl' }, labelEl(spec, id), el('div', { class: 'val' }, inp, spec.unit ? el('span', { class: 'unit' }, spec.unit) : null), spec.hint ? el('div', { class: 'hint' }, spec.hint) : null);
  }
  // range lineal o logarítmico con caja numérica
  const log = spec.type === 'log';
  const toS = v => (log ? Math.log10(v) : v), fromS = s => (log ? 10 ** s : s);
  const digits = spec.digits ?? (spec.step >= 1 ? 0 : Math.max(0, Math.ceil(-Math.log10(spec.step || 0.01))));
  const num = el('input', { type: 'number', id, min: spec.min, max: spec.max, step: log ? 'any' : spec.step, value: (+value).toFixed(digits), 'aria-label': spec.label });
  const rng = el('input', { type: 'range', min: toS(spec.min), max: toS(spec.max), step: log ? 0.01 : spec.step, value: toS(value), 'aria-label': spec.label + ' (deslizador)' });
  const fire = v => { v = Math.max(spec.min, Math.min(spec.max, v)); if (log) v = +v.toPrecision(3); onChange(spec.key, v); return v; };
  rng.addEventListener('input', () => { const v = fromS(+rng.value); num.value = (log ? +v.toPrecision(3) : v).toFixed(digits); });
  rng.addEventListener('change', () => { const v = fire(fromS(+rng.value)); num.value = v.toFixed(digits); });
  num.addEventListener('change', () => { const v = fire(+num.value); num.value = v.toFixed(digits); rng.value = toS(v); });
  return el('div', { class: 'ctl' }, labelEl(spec, id), el('div', { class: 'val' }, num, spec.unit ? el('span', { class: 'unit' }, spec.unit) : null), rng,
    spec.hint ? el('div', { class: 'hint' }, spec.hint) : null);
}

const nacaOk = v => /^\d{4}$/.test(v) && +v.slice(2) >= 6 && +v.slice(2) <= 30;
const GROUND = [['none', 'Sin suelo (flujo libre)'], ['moving', 'Suelo móvil (cinta)'], ['fixed', 'Suelo fijo']];

// Explicaciones sencillas compartidas
export const TIPS = {
  naca: 'Forma del perfil. El 1.er dígito es cuánto se curva (más curva, más sustentación), el 2.º dónde está esa curva y los dos últimos el grosor en % de la longitud.',
  alpha: 'Inclinación del perfil respecto al aire. Más ángulo desvía más aire y da más sustentación… hasta que el aire se despega de la cara de succión (pérdida) y la fuerza cae de golpe.',
  inverted: 'Da la vuelta al perfil para que empuje hacia abajo, como el alerón de un coche de carreras.',
  ground: 'Pone un suelo debajo. Móvil: como un coche en pista (el suelo avanza con el aire). Fijo: como un túnel sin cinta, que deja una capa de aire lento pegada al suelo y reduce el efecto suelo.',
  hc: 'Distancia al suelo, medida en longitudes del perfil. Cerca del suelo el aire de debajo se acelera y la carga sube (efecto suelo); demasiado cerca se frena y la carga cae.',
};

export const CASE_SPECS = {
  airfoil: [
    { key: 'naca', label: 'Perfil NACA (4 dígitos)', type: 'text', validate: nacaOk, hint: 'mpxx: curvatura máx. m %, en p/10, espesor xx % (06–30)', tip: TIPS.naca },
    { key: 'alpha', label: 'Ángulo de ataque α', type: 'range', min: -10, max: 20, step: 0.5, unit: '°', tip: TIPS.alpha },
    { key: 'inverted', label: 'Invertido (genera carga hacia abajo)', type: 'check', tip: TIPS.inverted },
    { key: 'ground', label: 'Suelo', type: 'select', options: GROUND, string: true, tip: TIPS.ground },
    { key: 'hc', label: 'Altura al suelo h/c', type: 'range', min: 0.04, max: 1.2, step: 0.01, show: p => p.ground !== 'none', hint: 'Distancia del punto más bajo del perfil al suelo, en cuerdas', tip: TIPS.hc },
  ],
  multi: [
    { key: 'naca', label: 'Elemento principal (NACA)', type: 'text', validate: nacaOk, tip: 'Forma del elemento grande del alerón. ' + TIPS.naca },
    { key: 'flapNaca', label: 'Flap (NACA)', type: 'text', validate: nacaOk, tip: 'Forma del flap, el elemento pequeño de detrás. Mismo código de 4 dígitos que el principal.' },
    { key: 'flapChord', label: 'Cuerda del flap', type: 'range', min: 0.2, max: 0.6, step: 0.01, unit: 'c', tip: 'Tamaño del flap respecto al elemento principal. Un flap más grande da más carga, pero también más resistencia.' },
    { key: 'flapAngle', label: 'Ángulo del flap δ', type: 'range', min: 0, max: 45, step: 1, unit: '°', tip: 'Inclinación del flap. Más ángulo = más carga, hasta que el aire no puede seguir la curva y se despega del flap.' },
    { key: 'gap', label: 'Gap', type: 'range', min: 0.005, max: 0.06, step: 0.001, unit: 'c', digits: 3, tip: 'Rendija entre el elemento principal y el flap. Por ella pasa un chorro de aire rápido que ayuda al flap a no despegarse. Ni muy grande ni muy pequeña: hay un punto óptimo.' },
    { key: 'overlap', label: 'Solape', type: 'range', min: -0.03, max: 0.06, step: 0.005, unit: 'c', digits: 3, tip: 'Cuánto se mete el flap por debajo del final del elemento principal. Cambia hacia dónde sale el chorro de la rendija.' },
    { key: 'alpha', label: 'Ángulo de ataque α', type: 'range', min: -8, max: 16, step: 0.5, unit: '°', tip: TIPS.alpha },
    { key: 'inverted', label: 'Invertido (alerón de competición)', type: 'check', tip: TIPS.inverted },
    { key: 'ground', label: 'Suelo', type: 'select', options: GROUND, string: true, tip: TIPS.ground },
    { key: 'hc', label: 'Altura al suelo h/c', type: 'range', min: 0.05, max: 1.2, step: 0.01, show: p => p.ground !== 'none', tip: TIPS.hc },
  ],
  car: [
    { key: 'rideF', label: 'Altura del fondo delante', type: 'range', min: 5, max: 100, step: 1, unit: 'mm', hint: 'La garganta del túnel queda 70 mm por encima del fondo', tip: 'Altura del fondo plano en la parte delantera. Más bajo: el aire pasa más rápido por debajo y el coche se pega más al suelo, hasta que el hueco es tan pequeño que el aire se ahoga.' },
    { key: 'rideR', label: 'Altura del fondo detrás', type: 'range', min: 5, max: 140, step: 1, unit: 'mm', tip: 'Altura del fondo en la parte trasera. Si es mayor que la delantera (rake), el túnel de debajo se abre como un embudo y suele dar más carga.' },
    { key: 'diffAngle', label: 'Ángulo del difusor', type: 'range', min: 0, max: 25, step: 0.5, unit: '°', tip: 'Inclinación de la parte trasera del fondo. Al abrirse, frena el aire de debajo poco a poco y «tira» de más aire por el fondo; si se abre demasiado, el aire se despega y deja de funcionar.' },
    { key: 'frontWing', label: 'Alerón delantero', type: 'check', tip: 'Pone o quita el alerón delantero: da carga al morro y ayuda a que el coche gire.' },
    { key: 'frontAngle', label: 'Ángulo alerón delantero', type: 'range', min: -4, max: 16, step: 0.5, unit: '°', show: p => p.frontWing, tip: 'Inclinación del alerón delantero. Más ángulo = más carga delante (más agarre del morro), pero también más resistencia.' },
    { key: 'rearWing', label: 'Alerón trasero', type: 'check', tip: 'Pone o quita el alerón trasero: da carga a la parte de atrás y estabilidad.' },
    { key: 'rearAngle', label: 'Ángulo alerón trasero', type: 'range', min: -4, max: 22, step: 0.5, unit: '°', show: p => p.rearWing, tip: 'Inclinación del alerón trasero. Más ángulo = más carga atrás, a cambio de más resistencia y menos velocidad punta.' },
    { key: 'ground', label: 'Suelo', type: 'select', options: [['moving', 'Suelo móvil (como en pista)'], ['fixed', 'Suelo fijo (túnel sin cinta)']], string: true, tip: TIPS.ground },
  ],
  cylinder: [
    { key: 'spin', label: 'Giro ωR/U (efecto Magnus)', type: 'range', min: -3, max: 3, step: 0.05, digits: 2, tip: 'Hace girar el cilindro. Al girar arrastra el aire de un lado más rápido que el del otro y aparece una fuerza lateral (efecto Magnus, como en un balón con efecto).' },
  ],
  draw: [
    { key: 'brush', label: 'Radio del pincel', type: 'range', min: 2, max: 40, step: 1, unit: 'celdas', tip: 'Tamaño del pincel con el que dibujas o borras obstáculos sobre la vista.' },
  ],
  // el caso «Modelo 3D» construye sus controles en main.js (dependen de las medidas del modelo)
  model: [],
};

export const RES = {
  low: { label: 'Baja · 512×256', nx: 512, ny: 256 },
  mid: { label: 'Media · 768×384', nx: 768, ny: 384 },
  high: { label: 'Alta · 1024×512', nx: 1024, ny: 512 },
  ultra: { label: 'Muy alta · 1536×768', nx: 1536, ny: 768 },
};

export const FIELDS = [
  { id: 0, key: 'speed', label: 'Velocidad |u|', cmap: 0, range: [0, 1.7], unit: 'm/s', scale: 'U' },
  { id: 1, key: 'ux', label: 'Componente uₓ (flujo inverso en azul)', cmap: 1, range: [-1.2, 1.2], mid: 0, unit: 'm/s', scale: 'U' },
  { id: 2, key: 'uy', label: 'Componente vertical u_y', cmap: 1, range: [-0.8, 0.8], mid: 0, unit: 'm/s', scale: 'U' },
  { id: 3, key: 'cp', label: 'Presión (Cp)', cmap: 1, range: [-2.5, 1], mid: 0, unit: 'Pa', scale: 'q' },
  { id: 4, key: 'vort', label: 'Vorticidad ω', cmap: 1, range: [-10, 10], mid: 0, unit: '1/s', scale: 'w' },
  { id: 5, key: 'dye', label: 'Humo (trazador pasivo)', cmap: 0, range: [0, 1], unit: '' },
];

export const FLOW_SPECS = [
  { key: 'res', label: 'Resolución de la malla', type: 'select', options: Object.entries(RES).map(([k, r]) => [k, r.label]), string: true, hint: 'Más celdas = más detalle de la capa límite y más Re posible, pero más lento',
    tip: 'Cuántas celdas tiene la cuadrícula del túnel. Más celdas = más detalle, sobre todo pegado a la superficie, pero el cálculo va más lento.' },
  { key: 'U', label: 'Velocidad del aire U∞', type: 'range', min: 1, max: 90, step: 1, unit: 'm/s',
    tip: 'Velocidad del aire (o del coche). Cambia las fuerzas en newtons, que crecen con el cuadrado de la velocidad; los coeficientes no cambian.' },
  { key: 'L', label: 'Longitud de referencia', type: 'range', min: 0.01, max: 6, step: 0.01, unit: 'm', hint: 'Cuerda, diámetro o longitud del coche: fija el Re físico y las unidades SI',
    tip: 'Tamaño real del objeto (la longitud del perfil, el diámetro o el largo del coche). Sirve para pasar los resultados a metros, newtons y hercios.' },
  { key: 'ReSim', label: 'Re simulado', type: 'log', min: 20, max: 60000, unit: '', hint: 'Fija la viscosidad de la red (τ). Por encima de ~2·10⁴ la capa límite queda poco resuelta',
    tip: 'Número de Reynolds de la simulación: cuánto pesa la velocidad frente a la viscosidad del aire. El real es mucho mayor; subirlo acerca el resultado a la realidad, pero el cálculo se vuelve más inestable.' },
  { key: 'Ulat', label: 'Velocidad de red U_red (Mach de red)', type: 'range', min: 0.03, max: 0.14, step: 0.005, digits: 3, hint: 'Ma = U_red·√3. Menor = más incompresible pero más pasos por segundo físico',
    tip: 'Ajuste interno del método: la velocidad del aire dentro de la cuadrícula. Más baja = más precisa (el aire se comprime menos), pero tarda más en simular cada segundo.' },
  { key: 'les', label: 'Turbulencia (LES Smagorinsky)', type: 'select', options: [['auto', 'Automática (si Re > 400)'], ['on', 'Activada'], ['off', 'Desactivada (DNS 2D)']], string: true,
    tip: 'Modelo de turbulencia: imita el efecto de los remolinos más pequeños que una celda. Permite simular a Re más altos sin que el cálculo explote.' },
  { key: 'cs', label: 'Constante de Smagorinsky Cs', type: 'range', min: 0.05, max: 0.2, step: 0.01, digits: 2, show: f => f.les !== 'off',
    tip: 'Intensidad del modelo de turbulencia. Más alta = más estable, pero suaviza y borra detalles del flujo.' },
];

export class ParamPanel {
  constructor(root, specs, values, onChange, { before = null, after = null } = {}) {
    this.root = root; this.specs = specs; this.values = values; this.onChange = onChange; this.before = before; this.after = after;
    this.render();
  }

  render() {
    this.root.innerHTML = '';
    if (this.before) this.root.append(this.before());
    for (const s of this.specs) {
      if (s.show && !s.show(this.values)) continue;
      this.root.append(control(s, this.values[s.key], (k, v) => {
        this.values[k] = v;
        this.onChange(k, v);
        if (this.specs.some(q => q.show)) this.render();
      }));
    }
    if (this.after) this.root.append(this.after());
  }
}
