// Medidas sobre la telemetría de una vuelta para las prácticas guiadas.
// La telemetría se graba cada ds = 2 m de distancia sobre la línea central (índice i ↔ s = i·ds desde meta).
import { G } from '../physics/params.js';

const idx = (lap, s) => Math.max(0, Math.min(lap.n - 1, Math.round(s / lap.ds)));

/** Curva por su etiqueta («T1», «T10»…). */
export const cornerByTag = (corners, tag) => corners.find(c => c.name.split(' ')[0] === tag);

/** Velocidad máxima de la vuelta [km/h]. */
export function maxSpeed(lap) {
  let m = 0;
  for (let i = 0; i < lap.n; i++) m = Math.max(m, lap.data.speed[i]);
  return m;
}

/** Velocidad mínima [km/h] en ±half metros alrededor de s (paso por curva). */
export function minSpeedNear(lap, s, half = 80) {
  let m = Infinity;
  for (let i = idx(lap, s - half); i <= idx(lap, s + half); i++) m = Math.min(m, lap.data.speed[i]);
  return m;
}

/**
 * Frenada más fuerte entre sFrom y sTo: se promedia la zona en la que la deceleración supera el 85 % del pico
 * (así el resultado no depende de una sola muestra ni del primer golpe de cabeceo).
 * Devuelve la transferencia de carga medida (carga delantera − estática − downforce delantero) y la teórica m·a·h/L.
 */
export function brakingPeak(lap, p, sFrom = 0, sTo = 1e9) {
  const d = lap.data, i0 = idx(lap, sFrom), i1 = idx(lap, sTo);
  let iMin = i0;
  for (let i = i0; i <= i1; i++) if (d.ax[i] < d.ax[iMin]) iMin = i;
  const thr = 0.85 * d.ax[iMin];
  let a = iMin, b = iMin;
  while (a > i0 && d.ax[a - 1] <= thr) a--;
  while (b < i1 && d.ax[b + 1] <= thr) b++;
  let ax = 0, fz = 0, fr = 0, dn = 0, v = 0, n = 0;
  for (let i = a; i <= b; i++) { ax += d.ax[i]; fz += d.FzFL[i] + d.FzFR[i]; fr += d.FzRL[i] + d.FzRR[i]; dn += d.downF[i]; v += d.speed[i]; n++; }
  ax /= n; fz /= n; fr /= n; dn /= n; v /= n;
  const decel = -ax * G;                                   // m/s² (positiva)
  const staticF = p.m * G * p.b / p.L;                     // carga estática del eje delantero
  const dFzMeas = fz - staticF - dn;
  const dFzFormula = p.m * decel * p.hcg / p.L;
  return { axG: -ax, decel, Ffront: fz, Frear: fr, frontShare: fz / (fz + fr), downF: dn, staticF, dFzMeas, dFzFormula, v, sStart: a * lap.ds, sEnd: b * lap.ds };
}

/** Deslizamiento longitudinal más negativo (frenada) de un eje [%] en un tramo. */
export function minSlip(lap, key, sFrom = 0, sTo = 1e9) {
  let m = 0;
  for (let i = idx(lap, sFrom); i <= idx(lap, sTo); i++) m = Math.min(m, lap.data[key][i]);
  return m;
}

/** Punto (s) donde empieza la frenada antes de sApex: primera muestra hacia atrás con freno < 5 %. */
export function brakeStart(lap, sApex, back = 400) {
  let i = idx(lap, sApex);
  const iLim = idx(lap, sApex - back);
  while (i > iLim && lap.data.brk[i] < 5) i--;           // llegar a la zona de freno
  while (i > iLim && lap.data.brk[i] >= 5) i--;          // y recorrerla hasta su inicio
  return i * lap.ds;
}

/** Igualdad de setups (para saber con qué setup se dio una vuelta). */
export const sameKit = (a, b) => JSON.stringify(a.aeroKit || null) === JSON.stringify(b.aeroKit || null);
export const sameSetup = (a, b) => sameKit(a, b) && Object.keys(b).every(k => k === 'aeroKit' || Math.abs((a[k] ?? NaN) - b[k]) < 1e-9);
