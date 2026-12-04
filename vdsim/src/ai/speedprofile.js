// Perfil de velocidad sobre la trazada con el diagrama g-g-V del setup (lap-sim de masa puntual).
// Límite en curva: v²|κ| = push · ay_max(v)  (punto fijo, porque ay_max crece con v por la aero)
// Pasadas hacia atrás (frenada) y hacia delante (tracción/potencia) con elipse de adherencia.

function lookup(tab, arr, v) {
  const f = Math.max(0, v) / tab.dv;
  const i = Math.min(tab.n - 2, Math.floor(f));
  const t = Math.min(1, f - i);
  return arr[i] + t * (arr[i + 1] - arr[i]);
}

export function ggLookup(tab) {
  return {
    ay: v => lookup(tab, tab.ay, v),
    brk: v => lookup(tab, tab.brk, v),
    acc: v => lookup(tab, tab.acc, v),
    vTop: tab.vTop,
  };
}

/**
 * @param path  Path (trazada) con kappa y s
 * @param tab   tablas g-g-V de QSS.ggTables()
 * @param push  fracción de la adherencia que usa el piloto
 * Opcional (piloto automático por curva, ver driverPlan.js):
 * @param brkScale Float64Array(N): factor sobre la deceleración planificada en cada punto (1 = sin cambio)
 * @param gas      Float64Array(N): acelerador máximo en cada punto (1 = plena carga)
 * @param accTabs  Map(acelerador → tabla de aceleración) de QSS.accTable() para los valores de `gas` < 1
 * @returns {v: Float64Array, time: number, t: Float64Array (tiempo acumulado por punto)}
 */
export function speedProfile(path, tab, { push = 0.97, pushBrake = 0.95, brkScale = null, gas = null, accTabs = null } = {}) {
  const gg = ggLookup(tab);
  const N = path.N;
  const vlat = new Float64Array(N);
  const vmax = tab.vTop;
  for (let i = 0; i < N; i++) {
    const k = Math.abs(path.kappa[i]);
    if (k < 1e-5) { vlat[i] = vmax; continue; }
    let v = 30;
    for (let it = 0; it < 30; it++) v = Math.sqrt(push * gg.ay(v) / k);
    vlat[i] = Math.min(vmax, v);
  }
  const ds = i => { const j = (i + 1) % N; return (j === 0 ? path.length : path.s[j]) - path.s[i]; };
  const ellipse = (v, k, amax) => {
    const ay = v * v * Math.abs(k), aym = push * gg.ay(v);
    const r = Math.min(1, ay / Math.max(aym, 1e-3));
    return amax * Math.sqrt(Math.max(0, 1 - r * r));
  };
  let i0 = 0;
  for (let i = 1; i < N; i++) if (vlat[i] < vlat[i0]) i0 = i;
  const v = Float64Array.from(vlat);
  // hacia atrás (frenada)
  for (let c = 0; c < N; c++) {
    const i = (i0 - c - 1 + 2 * N) % N, j = (i + 1) % N;
    const amax = brkScale ? pushBrake * gg.brk(v[j]) * brkScale[i] : pushBrake * gg.brk(v[j]);
    const a = ellipse(v[j], path.kappa[j], amax);
    const vb = Math.sqrt(v[j] * v[j] + 2 * a * ds(i));
    if (vb < v[i]) v[i] = vb;
  }
  // hacia delante (aceleración)
  for (let c = 0; c < N; c++) {
    const i = (i0 + c) % N, j = (i + 1) % N;
    let vf;
    if (gas && gas[i] < 1) {
      // acelerador limitado por el piloto: la aceleración disponible puede ser negativa (no mantiene la velocidad)
      const acc = lookup(tab, accTabs.get(gas[i]), v[i]);
      const a = acc > 0 ? ellipse(v[i], path.kappa[i], acc) : acc;
      vf = Math.sqrt(Math.max(4, v[i] * v[i] + 2 * a * ds(i)));
    } else {
      const a = ellipse(v[i], path.kappa[i], Math.max(0, gg.acc(v[i])));
      vf = Math.sqrt(v[i] * v[i] + 2 * a * ds(i));
    }
    if (vf < v[j]) v[j] = vf;
  }
  const t = new Float64Array(N + 1);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    t[i + 1] = t[i] + ds(i) / Math.max(0.5 * (v[i] + v[j]), 0.5);
  }
  return { v, time: t[N], t, vlat };
}
