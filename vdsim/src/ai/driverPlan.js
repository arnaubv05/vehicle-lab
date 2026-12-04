// Plan de conducción: lo que el usuario decide sobre cómo conduce el piloto automático.
//   corners: ajustes por curva { [nombre]: { gas: %, brake: % } }
//   handles: puntos de control de la trazada editada (ver lineEdit.js)
//
// Zonas de cada curva k (índices de la trazada):
//   frenada  = (vértice k−1, vértice k]   — toda frenada en ese tramo es para llegar a la curva k
//   tracción = [vértice k, fin geométrico de la curva + 20 m]  (sin pasar del inicio de frenada de la k+1)
// El vértice es el punto de velocidad mínima del perfil base dentro de la curva; las zonas se calculan
// con el perfil sin ajustes, así que no se desplazan al cambiar los porcentajes.
//
// Efecto en la física (no es cosmético):
//   Freno b → la deceleración planificada en la frenada de esa curva se multiplica por b
//            (b < 1: frena antes y más suave; b > 1: apura por encima del margen habitual del piloto).
//   Gas g   → el perfil se calcula con el motor a carga parcial g en la salida y el controlador nunca
//            pisa el acelerador por encima de g en esa zona.

import { speedProfile } from './speedprofile.js';

export const GAS = { min: 20, max: 100, step: 5, def: 100 };
export const BRAKE = { min: 40, max: 105, step: 5, def: 100 };
const EXIT_EXTRA = 20;   // m tras el fin geométrico de la curva en los que sigue mandando el ajuste de gas

const clamp = (x, r) => Math.min(r.max, Math.max(r.min, Math.round((Number.isFinite(+x) ? +x : r.def) / r.step) * r.step));

export function defaultPlan() { return { v: 1, corners: {}, handles: [] }; }

/** Copia limpia: valores dentro de rango y sin entradas por defecto (para comparar y guardar). */
export function normalizePlan(plan) {
  const out = defaultPlan();
  if (!plan) return out;
  for (const [name, c] of Object.entries(plan.corners || {})) {
    const gas = clamp(c.gas, GAS), brake = clamp(c.brake, BRAKE);
    if (gas !== GAS.def || brake !== BRAKE.def) out.corners[name] = { gas, brake };
  }
  out.handles = (plan.handles || [])
    .filter(h => Number.isFinite(h.s) && Number.isFinite(h.n))
    .map(h => ({ s: +(+h.s).toFixed(2), n: +(+h.n).toFixed(3), R: Math.min(150, Math.max(15, Math.round(h.R || 40))) }))
    .sort((a, b) => a.s - b.s);
  return out;
}

export const planKey = plan => JSON.stringify(normalizePlan(plan));
export const cornerSetting = (plan, name) => ({ gas: GAS.def, brake: BRAKE.def, ...((plan && plan.corners && plan.corners[name]) || {}) });

/** Recorre el rango circular [a, b] de índices (ambos incluidos). */
function forRange(a, b, N, fn) {
  const len = ((b - a) % N + N) % N;
  for (let k = 0; k <= len; k++) fn((a + k) % N);
}

/** Índice de la trazada cuya posición sobre la línea central (sCentre) es la más próxima por debajo de s. */
export function lineIndexAtCentre(line, s, L) {
  const sc = line.sCentre, N = line.N;
  s = ((s % L) + L) % L;
  if (s < sc[0]) return N - 1;
  let lo = 0, hi = N - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (sc[m] <= s) lo = m; else hi = m - 1; }
  return lo;
}

/**
 * Zonas de frenada y tracción de cada curva detectada en el circuito.
 * @param v perfil de velocidad base (sin ajustes) sobre la misma trazada
 */
export function cornerZones(track, line, v) {
  const N = line.N, L = track.length;
  const idx = s => lineIndexAtCentre(line, s, L);
  const zones = track.corners.map((c, k) => {
    const iS = idx(track.s[c.start]), iE = idx(track.s[c.end]);
    let iApex = iS, vmin = Infinity;
    forRange(iS, iE, N, i => { if (v[i] < vmin) { vmin = v[i]; iApex = i; } });
    return { k, name: c.name, radius: c.radius, kappa: c.kappa, iApex, vApex: vmin, iGeoEnd: idx(track.s[c.end] + EXIT_EXTRA) };
  });
  const K = zones.length;
  for (let k = 0; k < K; k++) {
    const z = zones[k], prev = zones[(k - 1 + K) % K];
    z.iPrevApex = prev.iApex;
    // inicio de la frenada: velocidad máxima entre el vértice anterior y este
    let iPeak = (prev.iApex + 1) % N, vmax = -Infinity;
    forRange((prev.iApex + 1) % N, (z.iApex - 1 + N) % N, N, i => { if (v[i] > vmax) { vmax = v[i]; iPeak = i; } });
    z.iBrake = iPeak; z.vPeak = vmax;
  }
  for (let k = 0; k < K; k++) {
    const z = zones[k], next = zones[(k + 1) % K];
    const dGeo = ((z.iGeoEnd - z.iApex) % N + N) % N, dNext = ((next.iBrake - z.iApex) % N + N) % N;
    z.iExitEnd = dGeo <= dNext ? z.iGeoEnd : next.iBrake;
    z.sApex = line.s[z.iApex]; z.sBrake = line.s[z.iBrake]; z.sExitEnd = line.s[z.iExitEnd];
  }
  return zones;
}

/** Arrays por punto (factor de frenada y acelerador máximo) a partir de los ajustes por curva. */
export function planArrays(N, zones, corners) {
  const brk = new Float64Array(N).fill(1), gas = new Float64Array(N).fill(1);
  let anyBrake = false, anyGas = false;
  const gasValues = new Set();
  for (const z of zones) {
    const c = corners && corners[z.name];
    if (!c) continue;
    const b = (c.brake ?? 100) / 100, g = (c.gas ?? 100) / 100;
    if (b !== 1) { anyBrake = true; forRange((z.iPrevApex + 1) % N, z.iApex, N, i => { brk[i] = b; }); }
    if (g < 1) { anyGas = true; gasValues.add(g); forRange(z.iApex, z.iExitEnd, N, i => { gas[i] = g; }); }
  }
  return { brk, gas, anyBrake, anyGas, any: anyBrake || anyGas, gasValues: [...gasValues] };
}

/**
 * Perfil de velocidad con el plan del piloto.
 * @param ctx { track, qss, accTabs (Map caché, opcional), push }
 * @returns { profile, base, zones, arrays }
 */
export function planProfile(line, tab, corners, ctx) {
  const push = ctx.push ?? 0.97;
  const opts = { push, pushBrake: push - 0.02 };
  const base = speedProfile(line, tab, opts);
  if (!ctx.track || !line.sCentre) return { profile: base, base, zones: null, arrays: null };
  const zones = cornerZones(ctx.track, line, base.v);
  const arrays = planArrays(line.N, zones, corners);
  if (!arrays.any) return { profile: base, base, zones, arrays };
  const accTabs = ctx.accTabs || new Map();
  for (const g of arrays.gasValues) if (!accTabs.has(g)) accTabs.set(g, ctx.qss.accTable(g, (tab.n - 1) * tab.dv, tab.dv));
  const profile = speedProfile(line, tab, {
    ...opts,
    brkScale: arrays.anyBrake ? arrays.brk : null,
    gas: arrays.anyGas ? arrays.gas : null,
    accTabs,
  });
  return { profile, base, zones, arrays };
}

/**
 * Efecto estimado de cada curva (perfil cuasi-estático): Δt de la vuelta si solo esa curva tuviera su ajuste.
 * @returns [{ name, gas, brake, dt, vApexBase, vApex }]
 */
export function cornerEstimates(line, tab, corners, ctx, planned) {
  const pl = planned || planProfile(line, tab, corners, ctx);
  if (!pl.zones) return [];
  return pl.zones.map(z => {
    const c = { gas: GAS.def, brake: BRAKE.def, ...((corners && corners[z.name]) || {}) };
    let dt = 0;
    if (c.gas !== GAS.def || c.brake !== BRAKE.def) {
      const one = planProfile(line, tab, { [z.name]: c }, ctx);
      dt = one.profile.time - pl.base.time;
    }
    return { name: z.name, gas: c.gas, brake: c.brake, dt, vApexBase: pl.base.v[z.iApex], vApex: pl.profile.v[z.iApex], zone: z };
  });
}
