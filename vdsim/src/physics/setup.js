// Definición del setup editable y su traducción a parámetros físicos.
import { baseParams, baseTyre, G } from './params.js';
import { dpiOf } from './pacejka.js';

// Cada parámetro: clave, etiqueta, grupo, unidad, min, max, paso, valor por defecto y una explicación
// breve en lenguaje llano (tip) que la interfaz muestra en el icono ⓘ.
export const SETUP_DEFS = [
  { key: 'frontWing',  label: 'Alerón delantero',        group: 'Aerodinámica', unit: 'pos', min: 0,   max: 12,  step: 1,    def: 6,
    tip: 'Ángulo del alerón delantero. Más ángulo pega más el morro al suelo y el coche gira mejor en curvas rápidas, pero la trasera puede volverse nerviosa.' },
  { key: 'rearWing',   label: 'Alerón trasero',          group: 'Aerodinámica', unit: 'pos', min: 0,   max: 15,  step: 1,    def: 7,
    tip: 'Ángulo del alerón trasero. Más ángulo da estabilidad y tracción en curva, a cambio de más resistencia al aire y menos velocidad punta.' },
  { key: 'rideF',      label: 'Altura delantera',        group: 'Aerodinámica', unit: 'mm',  min: 18,  max: 50,  step: 1,    def: 32,
    tip: 'Distancia del morro al suelo. Más bajo genera más carga con el fondo plano, pero si baja demasiado el suelo se «ahoga» y la pierde de golpe.' },
  { key: 'rideR',      label: 'Altura trasera',          group: 'Aerodinámica', unit: 'mm',  min: 35,  max: 90,  step: 1,    def: 62,
    tip: 'Altura de la parte trasera. Subirla respecto a la delantera (más «rake») suele dar más carga y pasar el equilibrio hacia delante.' },
  { key: 'springF',    label: 'Muelle delantero (rueda)', group: 'Suspensión',  unit: 'N/mm', min: 150, max: 450, step: 10,   def: 280,
    tip: 'Dureza de la suspensión delantera. Más dura: el morro se mueve menos y la aerodinámica es más estable, pero copia peor los baches y los pianos.' },
  { key: 'springR',    label: 'Muelle trasero (rueda)',  group: 'Suspensión',   unit: 'N/mm', min: 120, max: 400, step: 10,   def: 230,
    tip: 'Dureza de la suspensión trasera. Más dura mantiene mejor la altura, pero puede restar tracción cuando el asfalto no es liso.' },
  { key: 'arbF',       label: 'Barra estab. delantera',  group: 'Suspensión',   unit: 'N/mm', min: 0,   max: 400, step: 10,   def: 150,
    tip: 'Barra que limita la inclinación del coche delante. Más dura: responde más rápido, pero tiende a irse de morro en las curvas (subviraje).' },
  { key: 'arbR',       label: 'Barra estab. trasera',    group: 'Suspensión',   unit: 'N/mm', min: 0,   max: 300, step: 10,   def: 100,
    tip: 'La misma barra, detrás. Más dura hace que la trasera deslice antes (sobreviraje); más blanda da más tracción a la salida de las curvas.' },
  { key: 'pressF',     label: 'Presión delantera',       group: 'Neumáticos',   unit: 'bar', min: 1.30, max: 2.00, step: 0.01, def: 1.60,
    tip: 'Presión de los neumáticos delanteros en caliente. Hay un punto de máximo agarre (≈ 1,55 bar en este modelo); alejarse por arriba o por abajo lo reduce.' },
  { key: 'pressR',     label: 'Presión trasera',         group: 'Neumáticos',   unit: 'bar', min: 1.30, max: 2.00, step: 0.01, def: 1.60,
    tip: 'Presión de los neumáticos traseros. Mismo punto óptimo que delante; además cambia la rigidez del neumático y, con ella, cómo responde la trasera.' },
  { key: 'brakeBias',  label: 'Reparto de frenada (del.)', group: 'Frenos',     unit: '%',   min: 50,  max: 70,  step: 0.5,  def: 60,
    tip: 'Parte de la frenada que hacen las ruedas delanteras. Muy alto: bloquean antes las delanteras; muy bajo: las traseras, y el coche puede cruzarse.' },
  { key: 'diffPower',  label: 'Bloqueo dif. en tracción', group: 'Diferencial', unit: '%',   min: 0,   max: 100, step: 5,    def: 40,
    tip: 'Cuánto obliga el diferencial a girar juntas las ruedas traseras al acelerar. Más: mejor tracción a la salida, pero el coche gira peor.' },
  { key: 'diffCoast',  label: 'Bloqueo dif. en retención', group: 'Diferencial', unit: '%',  min: 0,   max: 100, step: 5,    def: 20,
    tip: 'Lo mismo al soltar el acelerador y frenar. Más bloqueo estabiliza la trasera en la frenada, pero cuesta más meter el coche en la curva.' },
  { key: 'diffPreload', label: 'Precarga diferencial',   group: 'Diferencial',  unit: 'N·m', min: 0,   max: 300, step: 10,   def: 50,
    tip: 'Bloqueo mínimo que el diferencial tiene siempre, incluso sin acelerar. Suaviza el paso de freno a gas; demasiado vuelve torpe al coche en curvas lentas.' },
];

export function defaultSetup() {
  const s = {};
  for (const d of SETUP_DEFS) s[d.key] = d.def;
  return s;
}

export function clampSetup(s) {
  const o = { ...s };
  for (const d of SETUP_DEFS) {
    let v = o[d.key];
    if (!Number.isFinite(v)) v = d.def;
    v = Math.min(d.max, Math.max(d.min, v));
    o[d.key] = Math.round(v / d.step) * d.step;
    o[d.key] = +o[d.key].toFixed(4);
  }
  return o;
}

export const PRESETS = {
  'Baja carga':  { frontWing: 3, rearWing: 3, rideF: 30, rideR: 58 },
  'Equilibrado': {},
  'Alta carga':  { frontWing: 9, rearWing: 12, rideF: 30, rideR: 64 },
};

/**
 * Construye el objeto "car" con todos los parámetros derivados del setup.
 * Es el único punto donde el setup entra en la física.
 */
export function buildCar(setup, overrides = {}) {
  const p = baseParams();
  const tyre = baseTyre();
  Object.assign(p, overrides.params || {});
  Object.assign(tyre, overrides.tyre || {});
  const s = { ...defaultSetup(), ...setup };

  const car = { p, tyre, setup: s, flags: { ...(overrides.flags || {}) } };
  const { m, a, b, L } = p;
  const mu = p.mu;
  const ms = m - mu.reduce((x, y) => x + y, 0);
  car.ms = ms;
  // altura del CdG de la masa suspendida (las no suspendidas están a la altura del eje de rueda)
  car.hs = (m * p.hcg - mu.reduce((s, x, i) => s + x * p.R[i], 0)) / ms;
  // cargas estáticas totales por esquina
  const FzF = m * G * (b / L) / 2, FzR = m * G * (a / L) / 2;
  car.Fz0 = [FzF, FzF, FzR, FzR];
  car.Fs0 = car.Fz0.map((F, i) => F - mu[i] * G);          // carga suspendida estática
  car.msCorner = car.Fs0.map(F => F / G);
  // posiciones de las esquinas respecto al CdG (x adelante, y izquierda)
  car.xi = [a, a, -b, -b];
  car.yi = [p.tf / 2, -p.tf / 2, p.tr / 2, -p.tr / 2];
  car.track = [p.tf, p.tf, p.tr, p.tr];

  // muelles (tasa en rueda) y barras (rigidez equivalente en rueda)
  car.k = [s.springF, s.springF, s.springR, s.springR].map(v => v * 1000);
  car.kArbF = s.arbF * 1000; car.kArbR = s.arbR * 1000;
  car.c = car.k.map((k, i) => 2 * p.zeta * Math.sqrt(k * car.msCorner[i]));

  // neumáticos: presión -> dpi, rigidez vertical, resistencia a la rodadura
  car.dpi = [dpiOf(tyre, s.pressF), dpiOf(tyre, s.pressF), dpiOf(tyre, s.pressR), dpiOf(tyre, s.pressR)];
  car.kt = car.dpi.map(d => p.kt0 * (1 + tyre.ppz1 * d));
  car.crr = car.dpi.map(d => tyre.crr0 * (1 + tyre.crrP * d));
  car.tyreDefl0 = car.Fz0.map((F, i) => F / car.kt[i]);
  const ta = p.tyreAxle;
  car.lMu = [ta.front.lMu, ta.front.lMu, ta.rear.lMu, ta.rear.lMu];
  car.lKy = [ta.front.lKy, ta.front.lKy, ta.rear.lKy, ta.rear.lKy];
  car.lKx = [ta.front.lKx, ta.front.lKx, ta.rear.lKx, ta.rear.lKx];

  // alturas estáticas [m]
  car.rideF0 = s.rideF / 1000; car.rideR0 = s.rideR / 1000;

  // frenos: par por rueda con pedal = 1
  const bias = s.brakeBias / 100;
  car.brakeT = [bias / 2, bias / 2, (1 - bias) / 2, (1 - bias) / 2].map(f => f * p.brakeTorqueMax);

  // diferencial
  car.diffPower = s.diffPower / 100; car.diffCoast = s.diffCoast / 100; car.diffPreload = s.diffPreload;

  // altura del eje de balanceo en el CdG
  car.hra = p.hrcR + (p.hrcF - p.hrcR) * b / L;
  car.flags = car.flags || {};
  return car;
}

/** Diferencias entre dos setups: lista de {key, def, from, to}. */
export function diffSetups(a, b) {
  const out = [];
  for (const d of SETUP_DEFS) {
    if (Math.abs((a[d.key] ?? d.def) - (b[d.key] ?? d.def)) > 1e-9) out.push({ key: d.key, def: d, from: a[d.key], to: b[d.key] });
  }
  return out;
}
