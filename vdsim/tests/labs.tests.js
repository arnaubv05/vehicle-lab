// Tests de las prácticas guiadas: el motor (avance, corrección, informe) y las 5 prácticas de VD-Sim
// recorridas de principio a fin con la simulación real (vueltas con telemetría, sin interfaz).
import { LabRun, gradeNumber, rec, autoplay } from '../../shared/labs.js';
import { VD_LABS } from '../src/labs/labs.js';
import { buildCar, defaultSetup, clampSetup, SETUP_DEFS } from '../src/physics/setup.js';
import { Track } from '../src/track/track.js';
import { computeRacingLine } from '../src/ai/racingline.js';
import { runFlyingLap } from '../src/sim/simulation.js';
import { buildEditedLine, baseOffsetAt } from '../src/ai/lineEdit.js';
import { defaultPlan, normalizePlan, planKey } from '../src/ai/driverPlan.js';
import { analyzeSetup } from '../src/ui/explain.js';
import { frontWingClA, rearWingClA } from '../src/physics/aero.js';
import { withKit, validWing, buildWing, wingAt } from '../../shared/aerokit.js';
import { solveVLM } from '../../aerolab/src/analysis/vlm.js';

function chk(label, measured, expected, tolRel, unit = '', tolAbs = 0) {
  const tol = Math.max(Math.abs(expected) * tolRel, tolAbs);
  return { label, measured, expected, tol, unit, pass: Number.isFinite(measured) && Math.abs(measured - expected) <= tol };
}
function chkTrue(label, cond, detail = '') { return { label, measured: detail, expected: 'verdadero', pass: !!cond, bool: true }; }

let _env = null;
const env = () => { if (!_env) { const track = Track.catalunya(); _env = { track, base: computeRacingLine(track) }; } return _env; };

/** Adaptador sin interfaz con la misma forma que el de main.js (las vueltas «instantáneas» son vueltas reales). */
export function headlessApi() {
  const { track, base } = env();
  const st = { setup: defaultSetup(), plan: defaultPlan(), laps: [], id: 0, mode: 'auto', kit: { front: null, rear: null } };
  const cache = new Map();
  return {
    p: buildCar(defaultSetup()).p, corners: track.corners, defs: SETUP_DEFS,
    setup: () => st.setup, defaults: defaultSetup,
    setSetup: part => { st.setup = clampSetup({ ...st.setup, ...part }); },
    resetSetup: () => { st.setup = defaultSetup(); },
    analysis: s => {
      const k = JSON.stringify([s, st.plan]);
      if (!cache.has(k)) cache.set(k, analyzeSetup(s, buildEditedLine(track, base, st.plan.handles), { track, corners: st.plan.corners }));
      return cache.get(k);
    },
    laps: () => st.laps,
    live: () => ({ active: false, dist: 0, L: track.length, dirty: false, mode: st.mode }),
    quickLap: () => {
      const r = runFlyingLap(track, base, st.setup, { plan: st.plan, telemetry: true });
      if (!r.lap) return { ok: false, reason: r.reason };
      const lap = { ...r.lap, id: ++st.id, mode: 'auto', quick: true };
      st.laps.push(lap);
      return { ok: true, lap };
    },
    plan: () => st.plan, planKey: () => planKey(st.plan), applyPlan: p => { st.plan = normalizePlan(p); },
    baseOffsetAt: s => baseOffsetAt(base, s, track.length), clearLine: () => { st.plan = normalizePlan({ ...st.plan, handles: [] }); },
    auto: () => { st.mode = 'auto'; }, resetFlying: () => {}, setTimeScale: () => {}, editLine: () => {},
    kitStore: () => ({ ...st.kit }), sendWing: w => { if (validWing(w)) st.kit[w.role] = w; },
    mountWing: role => { if (st.kit[role]) st.setup = withKit(st.setup, role, st.kit[role]); },
    unmountWing: role => { st.setup = withKit(st.setup, role, null); },
    builtin: role => { const c = role === 'front' ? frontWingClA(st.setup.frontWing) : rearWingClA(st.setup.rearWing); return { clA: c, cdA: role === 'front' ? 0.03 + 0.05 * c * c : 0.10 + 0.13 * c * c }; },
    openAeroLab: () => {},
  };
}

const engineTest = {
  name: 'Prácticas: motor (avance, corrección e informe)',
  run() {
    const out = [];
    const api = { x: 0 };
    const lab = {
      id: 't', title: 'Prueba', level: 'Básico', minutes: 1, goal: 'g',
      steps: [
        { type: 'predict', key: 'p', question: '¿?', options: ['a', 'b'], answer: ctx => (ctx.data.m.value > 1 ? 1 : 0) },
        { type: 'task', text: 't', check: a => a.x >= 2, record: (a, ctx) => rec(ctx, 'm', 'Medida', a.x * 1.5, 'u') },
        { type: 'question', key: 'q', kind: 'number', unit: 'u', tol: 0.05, text: 'q', answer: ctx => ctx.data.m.value },
        { type: 'question', key: 'c', kind: 'choice', options: ['x', 'y'], text: 'c', answer: 1 },
        { type: 'conclusion', text: 'fin' },
      ],
    };
    const r = new LabRun(lab, api);
    out.push(chkTrue('No avanza sin predicción', !r.next()));
    r.predict(1); out.push(chkTrue('Avanza tras predecir', r.next() && r.i === 1));
    r.tick(); out.push(chkTrue('La tarea espera mientras no se cumple', !r.status.ok && !r.next()));
    api.x = 2; r.tick(); out.push(chkTrue('La tarea se completa sola y registra la medida', r.status.ok && r.ctx.data.m.value === 3));
    r.next();
    out.push(chkTrue('Respuesta con coma decimal dentro de tolerancia', r.answer('3,1').ok));
    out.push(chkTrue('Respuesta fuera de tolerancia se marca mal', !r.answer('3,3').ok));
    r.answer('3'); r.next(); r.answer('0');
    out.push(chkTrue('Opción incorrecta se marca mal', !r.ctx.ans.c.ok));
    r.answer('1'); r.next(); r.next();
    out.push(chkTrue('Termina', r.done));
    const rep = r.report('Ana');
    out.push(chkTrue('Informe con medidas, predicción y puntuación', /Medida: 3,00 u/.test(rep.text) && /acertada/.test(rep.text) && /Puntuación: 2\/2/.test(rep.text) && /Alumno\/a: Ana/.test(rep.text), rep.text.split('\n').length + ' líneas'));
    out.push(chkTrue('CSV de medidas', rep.csv.startsWith('medida;valor;unidad') && rep.csv.includes('Medida;3;u')));
    const r2 = new LabRun(lab, api, JSON.parse(JSON.stringify(r.serialize())));
    out.push(chkTrue('Se recupera el progreso guardado', r2.done && r2.ctx.ans.q.ok && r2.i === r.i));
    out.push(chkTrue('Tolerancia absoluta y relativa', gradeNumber(0.02, 0, { tolAbs: 0.03 }) && !gradeNumber(1.2, 1, { tol: 0.1 })));
    return out;
  },
};

const solves = {
  'vd-barras': { 2: a => a.setSetup({ arbF: 350 }), 4: a => a.setSetup({ arbF: 50, arbR: 250 }) },
};

const vdLabsTest = {
  name: 'Prácticas VD-Sim: las 6 de principio a fin con la simulación real',
  run() {
    const out = [];
    const res = {};
    for (const lab of VD_LABS) {
      const api = headlessApi();
      const { run, log } = autoplay(lab, api, solves[lab.id]);
      res[lab.id] = run;
      out.push(chkTrue(`«${lab.title}» se completa (${lab.steps.length} pasos)`, run.done && !log.length, log.join(' · ') || 'ok'));
      const preds = lab.steps.filter(s => s.type === 'predict');
      out.push(chkTrue(`«${lab.title}»: cada predicción tiene resultado medido`, preds.every(s => Number.isInteger(s.answer(run.ctx, api))), preds.map(s => s.answer(run.ctx, api)).join(',')));
      const rep = run.report('Test');
      const nq = lab.steps.filter(s => s.type === 'question').length;
      out.push(chkTrue(`«${lab.title}»: informe completo`, rep.text.includes(`Puntuación: ${nq}/${nq}`) && !/NaN|undefined/.test(rep.text), `${rep.text.length} caracteres`));
    }
    const v = (id, k) => res[id].ctx.data[k] && res[id].ctx.data[k].value, K = (id, k) => res[id].ctx.k[k];
    // física: lo que miden las prácticas tiene que cuadrar con la teoría que enseñan
    if (res['vd-frenada'].done) {
      out.push(chk('Frenada T1: transferencia medida = m·a·h/L', v('vd-frenada', 'dFzMeas'), K('vd-frenada', 'formula'), 0.03, 'N'));
      out.push(chk('Carga estática delantera = 0,45·m·g', v('vd-frenada', 'staticF'), 0.45 * 755 * 9.81, 0.001, 'N'));
    }
    if (res['vd-barras'].done) out.push(chkTrue('Barras: LLTD del. dura > serie > del. blanda/tras. dura', v('vd-barras', 'lltd1') > v('vd-barras', 'lltd0') && v('vd-barras', 'lltd0') > v('vd-barras', 'lltd2'), `${v('vd-barras', 'lltd1').toFixed(1)} > ${v('vd-barras', 'lltd0').toFixed(1)} > ${v('vd-barras', 'lltd2').toFixed(1)} %`));
    if (res['vd-aero'].done) {
      const g3 = v('vd-aero', 'T3B') / v('vd-aero', 'T3A'), g10 = v('vd-aero', 'T10B') / v('vd-aero', 'T10A');
      out.push(chkTrue('Aero: mucha carga, menos punta y mejor vuelta en Montmeló', v('vd-aero', 'vmaxB') < v('vd-aero', 'vmaxA') && v('vd-aero', 'tB') < v('vd-aero', 'tA'), `${v('vd-aero', 'tA').toFixed(2)} → ${v('vd-aero', 'tB').toFixed(2)} s`));
      out.push(chkTrue('Aero: la ganancia relativa es mayor en la curva rápida (v²)', g3 > g10, `T3 +${((g3 - 1) * 100).toFixed(1)} %, T10 +${((g10 - 1) * 100).toFixed(1)} %`));
    }
    if (res['vd-frenos'].done) {
      out.push(chk('Frenos: reparto de cargas medido ≈ reparto ideal del modelo', K('vd-frenos', 'share'), K('vd-frenos', 'ideal'), 0, '%', 1.0));
      out.push(chkTrue('Frenos: 60 % es más rápido que 70 % y que 52 %', v('vd-frenos', 't60') < v('vd-frenos', 't70') && v('vd-frenos', 't60') < v('vd-frenos', 't52')));
      out.push(chkTrue('Frenos: con 70 % deslizan más las delanteras y con 52 % las traseras', Math.abs(v('vd-frenos', 'sF70')) > Math.abs(v('vd-frenos', 'sR70')) && Math.abs(v('vd-frenos', 'sR52')) > Math.abs(v('vd-frenos', 'sF52'))));
    }
    if (res['vd-trazada'].done) {
      const dReal = v('vd-trazada', 'tE') - v('vd-trazada', 'tRef'), dEst = K('vd-trazada', 'estE') - K('vd-trazada', 'estRef');
      out.push(chkTrue('Trazada: salirse 2 m de la óptima cuesta tiempo', dReal > 0, `${dReal.toFixed(3)} s`));
      out.push(chk('Trazada: el modelo cuasi-estático predice la pérdida', dEst, dReal, 0, 's', 0.1));
    }
    return out;
  },
};

const bridgeTest = {
  name: 'Del túnel a la pista: alerones de AeroLab en VD-Sim',
  run() {
    const out = [];
    const { track, base } = env();
    const lap = s => runFlyingLap(track, base, { ...defaultSetup(), ...s }, { telemetry: true });
    const ref = lap({});
    // 1) conexión exacta: un mapa importado igual al alerón de serie (sin palanca de cabeceo) da la misma vuelta
    const n = 81, h0 = 0, dh = 0.001, clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x)), clA = [], cdA = [];
    for (let i = 0; i < n; i++) { const c = frontWingClA(6) * (1 + 0.30 * clamp((0.030 - (h0 + i * dh)) / 0.030, -0.6, 0.6)); clA.push(c); cdA.push(0.03 + 0.05 * c * c); }
    const synth = { v: 1, role: 'front', name: 's', n, h0, dh, hDesign: 0.030, ground: true, pitchLever: 0, clA, cdA, design: { clA: clA[30], cdA: cdA[30] }, geom: {}, cd0: 0, hEP: 0 };
    const rc = rearWingClA(7), synthR = { v: 1, role: 'rear', name: 'r', n: 1, ground: false, clA: [rc], cdA: [0.10 + 0.13 * rc * rc], design: {}, geom: {}, cd0: 0, hEP: 0 };
    const same = lap({ aeroKit: { front: synth, rear: synthR } });
    out.push(chk('Mapa importado idéntico al de serie → misma vuelta', same.time, ref.time, 0, 's', 0.0005));
    out.push(chkTrue('Los mapas pasan la validación de datos de entrada', validWing(synth) && validWing(synthR) && !validWing({ ...synth, clA: clA.slice(1) }) && !validWing({ ...synth, n: 1e6 })));
    // 2) interpolación de la tabla
    const mid = wingAt(synth, 0.0305).clA, lo = wingAt(synth, -1).clA, hi = wingAt(synth, 9).clA;
    out.push(chkTrue('Interpolación lineal y límites de la tabla', Math.abs(mid - 0.5 * (clA[30] + clA[31])) < 1e-12 && lo === clA[0] && hi === clA[n - 1]));
    // 3) alerón delantero de la red de vórtices tipo fórmula
    const fw = buildWing(solveVLM, { planform: 'rect', span: 1.6, chord: 0.45, taper: 1, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.085 }, { role: 'front', cd0: 0.025, hEP: 0.15 });
    out.push(chk('Delantero tipo fórmula (VLM): C_LA ≈ el de serie', fw.design.clA, frontWingClA(6), 0.05, 'm²'));
    out.push(chkTrue('Delantero VLM: más carga al bajar el morro (efecto suelo)', wingAt(fw, 0.075).clA > wingAt(fw, 0.085).clA && wingAt(fw, 0.085).clA > wingAt(fw, 0.095).clA));
    const rf = lap({ aeroKit: { front: fw } });
    out.push(chkTrue('Vuelta válida con el delantero de AeroLab y tiempo a ±0,5 s del de serie', rf.valid && Math.abs(rf.time - ref.time) < 0.5, `${rf.time.toFixed(3)} s frente a ${ref.time.toFixed(3)} s`));
    // 4) trasero de un elemento: mucha menos carga → más punta y vuelta más lenta
    const rw = buildWing(solveVLM, { planform: 'rect', span: 1.0, chord: 0.6, taper: 1, sweep: 0, twist: 0, naca: '9412', alpha: 10, inverted: true, groundOn: false, height: 0.3 }, { role: 'rear', cd0: 0.03, hEP: 0.3 });
    const rr = lap({ aeroKit: { rear: rw } });
    const vmax = r => Math.max(...r.lap.data.speed.slice(0, r.lap.n));
    out.push(chkTrue('Trasero de un elemento: menos carga → más punta y vuelta más lenta', rr.valid && vmax(rr) > vmax(ref) + 5 && rr.time > ref.time + 0.5, `${rr.time.toFixed(2)} s, ${vmax(rr).toFixed(1)} km/h`));
    // 5) el «¿Por qué?» explica el cambio de alerón
    const A = analyzeSetup(defaultSetup(), base), B = analyzeSetup(withKit(defaultSetup(), 'front', fw), base);
    out.push(chkTrue('El modelo cuasi-estático ve el cambio (C_DA del alerón y punta)', B.rep.aero250.cdFW < A.rep.aero250.cdFW && B.rep.vTop > A.rep.vTop, `CdA ${A.rep.aero250.cdFW.toFixed(3)} → ${B.rep.aero250.cdFW.toFixed(3)}`));
    return out;
  },
};

export const LAB_TESTS = [engineTest, vdLabsTest, bridgeTest];
