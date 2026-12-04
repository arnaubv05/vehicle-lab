// Tests de las prácticas guiadas de AeroLab.
// Node no tiene GPU: el solver 2D se sustituye por un adaptador con curvas sintéticas (comprueba la lógica de las
// prácticas: tareas, medidas, corrección e informe). El Ala 3D usa el método de red de vórtices real.
// La física del solver 2D en las prácticas se comprueba aparte, en el navegador (tests.html y recorrido manual).
import { autoplay } from '../../shared/labs.js';
import { AERO_LABS, linfit } from '../src/labs/labs.js';
import { solveVLM } from '../src/analysis/vlm.js';
import { DEFAULTS } from '../src/geometry/shapes.js';
import { buildWing, wingAt, endplateFactor } from '../../shared/aerokit.js';

function result(name, ok, measured, expected, note = '') { return { name, ok: !!ok, measured, expected, note }; }
const linspace = (a, b, n) => Array.from({ length: n }, (_, i) => +(a + (b - a) * i / (n - 1)).toFixed(6));

/** Adaptador con la misma forma que el de main.js; las fuerzas 2D salen de modelos sencillos. */
export function fakeAeroApi() {
  const S = { kind: 'airfoil', params: JSON.parse(JSON.stringify(DEFAULTS)), flow: { airfoil: { ReSim: 6000, L: 0.5 }, cylinder: { ReSim: 100, L: 0.1 }, multi: { ReSim: 8000, L: 0.6 } }, viz: { field: 0 }, sweep: null, cfg: null };
  const P = () => S.params[S.kind];
  const sgn = () => (P().inverted ? -1 : 1);
  // modelos sintéticos (orden de magnitud plausible, solo para ejercitar la lógica)
  const clAirfoil = (p = P()) => {
    const a = p.alpha, base = a < 11 ? 0.085 * (a + 2) : 0.085 * 13 - 0.05 * (a - 11);
    let c = sgn() * base;
    if (p.ground !== 'none') c *= 1 + 0.5 / (p.hc + 0.15) * (p.hc < 0.1 ? p.hc / 0.1 : 1) * (p.ground === 'fixed' ? 0.85 : 1);
    return c;
  };
  const cdAirfoil = (p = P()) => 0.03 + 0.0006 * p.alpha * p.alpha + (p.alpha > 11 ? 0.03 * (p.alpha - 11) : 0);
  const clMulti = (p = P()) => -(1.8 - 900 * (p.gap - 0.018) ** 2);
  const forces = () => {
    const p = P();
    if (S.kind === 'airfoil') return { cl: clAirfoil(p), cd: cdAirfoil(p), cl2: NaN };
    if (S.kind === 'multi') return { cl: clMulti(p), cd: 0.1, cl2: 0.4 * clMulti(p) };
    if (S.kind === 'cylinder') return { cl: 0.9 * p.spin, cd: 1.4, cl2: NaN };
    return { cl: 0, cd: 0, cl2: NaN };
  };
  const vlm = { p: { planform: 'rect', span: 1.0, chord: 0.3, taper: 0.6, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.08 }, res: null };
  const solve = () => { const p = vlm.p; vlm.res = solveVLM({ ...p, height: p.groundOn ? p.height : null, nSpan: 36, nChord: 5 }); };
  solve();
  return {
    kind: () => S.kind, params: () => P(), flow: () => ({ U: 40, Ulat: 0.08, ...S.flow[S.kind] }),
    setKind: k => { S.kind = k; S.sweep = null; },
    setParams: o => { Object.assign(P(), o); },
    setFlow: o => { Object.assign(S.flow[S.kind], o); },
    viz: () => S.viz, setViz: o => Object.assign(S.viz, o),
    sweepCfg: (key, from, to, n) => { S.cfg = { key, from, to, n }; },
    startSweep: () => {
      const { key, from, to, n } = S.cfg, orig = { ...P() }, values = linspace(from, to, n);
      const res = values.map(x => { P()[key] = x; return { x, ...forces(), St: NaN }; });
      Object.assign(P(), orig);
      S.sweep = { key, values, results: res, done: true, running: false, i: n };
    },
    sweep: () => S.sweep,
    stats: () => ({ settled: true, progress: 1, window: 1e5, periodic: S.kind === 'cylinder' && S.flow.cylinder.ReSim > 47, St: 0.181, fLat: 0.0012, ...forces(), ...(S.kind === 'cylinder' ? { cd: 1.3 + 15 / S.flow.cylinder.ReSim } : {}) }),
    hz: () => 0.181 * 40 / S.flow.cylinder.L,
    info: () => ({ chordCells: 160 }),
    view3d: () => false, resetFlow: () => {},
    vlm: () => vlm, setVLM: o => { Object.assign(vlm.p, o); solve(); },
  };
}

export const LAB_TESTS_AERO = [
  {
    name: 'Enviar a VD-Sim: el mapa del alerón reproduce la red de vórtices (C_L·S, C_Di con placas, c_d0)',
    run() {
      const p = { planform: 'rect', span: 1.6, chord: 0.45, taper: 1, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.085 };
      const w = buildWing(solveVLM, p, { role: 'front', cd0: 0.025, hEP: 0.15 });
      const r = solveVLM({ ...p, nSpan: 36, nChord: 5 });
      const k = endplateFactor(0.15, 1.6);
      const eCl = Math.abs(wingAt(w, 0.085).clA - (-r.CL * r.S)), eCd = Math.abs(wingAt(w, 0.085).cdA - (r.CDi / k + 0.025) * r.S);
      const r2 = solveVLM({ ...p, height: 0.06, nSpan: 36, nChord: 5 });
      const e2 = Math.abs(wingAt(w, 0.06).clA - (-r2.CL * r2.S));
      const ok = eCl < 1e-4 && eCd < 1e-4 && e2 < 1e-4 && w.n === 21 && Math.abs(k - (1 + 1.9 * 0.15 / 1.6)) < 1e-12;
      return result(this.name, ok, `errores ${eCl.toExponential(1)} / ${eCd.toExponential(1)} / ${e2.toExponential(1)} m²; ${w.n} alturas`, '< 1e-4 m² (redondeo de la tabla)');
    },
  },
  {
    name: 'Prácticas AeroLab: las 5 se completan con un adaptador simulado (Ala 3D con el VLM real)',
    run() {
      const bad = [], done = [];
      for (const lab of AERO_LABS) {
        const api = fakeAeroApi();
        const { run, log } = autoplay(lab, api);
        const nq = lab.steps.filter(s => s.type === 'question').length;
        const rep = run.report('Test').text;
        const preds = lab.steps.filter(s => s.type === 'predict').every(s => Number.isInteger(s.answer(run.ctx, api)));
        if (!run.done || log.length || !preds || !rep.includes(`Puntuación: ${nq}/${nq}`) || /NaN|undefined/.test(rep)) bad.push(`${lab.id}: ${log.join(' · ') || (!preds ? 'predicción sin resultado' : 'informe incompleto')}`);
        else done.push(lab.id);
      }
      return result(this.name, !bad.length, `${done.length}/${AERO_LABS.length} completas`, '5/5, informes sin huecos', bad.join(' | '));
    },
  },
  {
    name: 'Práctica Ala 3D: C_Di del VLM = C_L²/(π·AR·e) y a igual C_L el AR 10 reduce la C_Di ≈ AR·e',
    run() {
      const lab = AERO_LABS.find(l => l.id === 'ae-ala3d'), api = fakeAeroApi();
      const { run } = autoplay(lab, api);
      const d = k => run.ctx.data[k].value;
      const formula = d('CL4') ** 2 / (Math.PI * 4 * d('e4'));
      const ratio = d('CDi4') / d('CDi10s'), pred = 10 * d('e10') / (4 * d('e4'));
      const ok = Math.abs(formula - d('CDi4')) / d('CDi4') < 0.01 && Math.abs(ratio - pred) / pred < 0.05 && d('CDi10') > d('CDi10s');
      return result(this.name, ok, `C_Di ${d('CDi4').toFixed(5)} vs fórmula ${formula.toFixed(5)}; relación ${ratio.toFixed(2)} vs ${pred.toFixed(2)}`, 'error < 1 % y < 5 %');
    },
  },
  {
    name: 'Práctica de pérdida: ajuste lineal de la curva C_l(α)',
    run() {
      const xs = [-4, -1.5, 1, 3.5, 6], ys = xs.map(x => 0.1 * (x + 2));
      const { a, b } = linfit(xs, ys);
      return result(this.name, Math.abs(a - 0.1) < 1e-12 && Math.abs(-b / a + 2) < 1e-9, `pendiente ${a.toFixed(4)}, α0 ${(-b / a).toFixed(3)}°`, '0,1000 y −2,000°');
    },
  },
];
