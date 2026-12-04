// Prácticas guiadas de dinámica vehicular (VD-Sim). Usan el motor compartido (shared/labs.js) y un adaptador
// `api` que main.js construye con la simulación real: vueltas, telemetría, setup, plan de conducción.
// Los valores esperados NUNCA están escritos a mano: salen de lo que mide la simulación en cada práctica.
// (Las cifras de las guías del profesor son las del setup de serie, medidas con tests/labs.tests.js.)
import { rec, val } from '../../../shared/labs.js';
import * as M from './metrics.js';
import { fmtLap } from '../ui/dom.js';
import { buildWing } from '../../../shared/aerokit.js';
import { solveVLM } from '../../../aerolab/src/analysis/vlm.js';

const f = (x, d = 1) => (Number.isFinite(x) ? x.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const sg = (x, d = 1) => (x >= 0 ? '+' : '−') + f(Math.abs(x), d);
const bucket = (x, edges) => { let i = 0; while (i < edges.length && x >= edges[i]) i++; return i; };
const cdist = (a, b, L) => { const d = Math.abs(a - b) % L; return Math.min(d, L - d); };
const balWord = b => (b > 0.03 ? 'subvirador' : b < -0.03 ? 'sobrevirador' : 'neutro');

/** Control del setup dentro de la práctica (usa los límites y nombres de SETUP_DEFS). */
function ctl(api, key) {
  const d = api.defs.find(q => q.key === key);
  return { label: d.label, min: d.min, max: d.max, step: d.step, unit: d.unit === 'pos' ? '' : d.unit, get: a => a.setup()[key], set: (a, v) => a.setSetup({ [key]: v }) };
}
/** ¿s coincide con ref en todo salvo en las claves indicadas? */
const onlyDiffers = (s, ref, keys) => (keys.includes('aeroKit') || M.sameKit(s, ref)) && Object.keys(ref).every(k => k === 'aeroKit' || keys.includes(k) || Math.abs(s[k] - ref[k]) < 1e-9);

/** Última vuelta del piloto automático, completa y sin mezclar ajustes, que cumple pred(setup, planKey, lap). */
function findLap(api, pred, valid = true) {
  const L = api.laps();
  for (let i = L.length - 1; i >= 0; i--) {
    const l = L[i];
    if (l.mixed || !l.data || l.n < 100 || l.mode !== 'auto' || l.valid !== valid) continue;
    if (pred(l.setup, l.plan, l)) return l;
  }
  return null;
}

/** Estado de una tarea «da una vuelta con estos ajustes» con mensajes que dicen qué falta. */
function lapTask(api, pred, need) {
  const lap = findLap(api, pred);
  if (lap) return { ok: true, msg: `Vuelta registrada: ${fmtLap(lap.time)}${lap.quick ? ' (instantánea)' : ''}` };
  if (!pred(api.setup(), api.planKey(), null)) return { ok: false, msg: need };
  const bad = findLap(api, pred, false), lv = api.live();
  if (bad && bad.id === Math.max(...api.laps().map(l => l.id))) return { ok: false, msg: 'La última vuelta con estos ajustes no fue válida (límites de pista). Corrige y repite.' };
  if (lv.mode !== 'auto') return { ok: false, msg: 'Activa el piloto automático (botón «Auto» o tecla M) o pulsa «Vuelta instantánea».' };
  if (lv.active && lv.dirty) return { ok: false, msg: 'La vuelta en curso empezó con otros ajustes y no cuenta: espera a la siguiente o pulsa «Vuelta instantánea».' };
  if (lv.active) return { ok: false, msg: `Vuelta en curso: ${Math.round(100 * lv.dist / lv.L)} %. Puedes acelerar el tiempo (×4 arriba) o pulsar «Vuelta instantánea».` };
  return { ok: false, msg: 'Esperando a que el coche cruce la línea de meta…' };
}

const QUICK = {
  label: 'Vuelta instantánea', slow: true,
  run: api => {
    const r = api.quickLap();
    return r.ok ? `Vuelta simulada con la misma física, sin esperar: ${fmtLap(r.lap.time)}${r.lap.valid ? '' : ' (no válida: límites de pista)'}. También aparece en la pestaña Vueltas.` : `La vuelta no terminó (${r.reason}).`;
  },
};
const prep = (label, partial = null, full = false) => ({
  label,
  run: api => {
    if (full) api.resetSetup();
    if (partial) api.setSetup(partial);
    api.auto(); api.resetFlying();
    return 'Listo: piloto automático y vuelta lanzada desde 400 m antes de meta.';
  },
});
const predLine = (ctx, key, options, ans) => {
  const p = ctx.pred[key];
  if (p == null || !Number.isInteger(ans)) return '';
  return `Predijiste «${options[p]}» y la simulación dice «${options[ans]}» ${p === ans ? '✓' : '✗'}.`;
};

// ------------------------------------------------------------------------------------------------ 1
const P_DFZ = ['Menos de 0,5 kN (unos 50 kg)', 'Entre 0,5 y 1,5 kN', 'Entre 1,5 y 4 kN', 'Más de 4 kN'];
const P_SHARE = ['El peso estático', 'La aerodinámica', 'La transferencia de carga'];
const dfzAns = ctx => bucket(val(ctx, 'dFzMeas') / 1000, [0.5, 1.5, 4]);
const shareAns = ctx => { const v = [val(ctx, 'staticF'), val(ctx, 'downF'), val(ctx, 'dFzMeas')]; return v.indexOf(Math.max(...v)); };

const frenada = {
  id: 'vd-frenada', title: 'Transferencia de carga en la frenada', level: 'Básico', minutes: 15,
  goal: 'Medir cuánta carga pasa del eje trasero al delantero en la frenada más fuerte del circuito (final de recta, curva 1) y comprobar que cumple <span class="lab-formula">ΔF<sub>z</sub> = m·a·h / L</span>.',
  theory: 'Al frenar, la inercia empuja el centro de gravedad (CdG) hacia delante. Como está a una altura h del suelo, aparece un par que descarga las ruedas traseras y carga las delanteras. La carga total no cambia: solo se reparte distinto. Por eso el eje delantero hace la mayor parte de la frenada.',
  teacher: 'Setup de serie: la T1 se frena a ≈ 3,97 g desde ≈ 266 km/h. Carga delantera ≈ 12,4 kN = estática 3,33 kN + aerodinámica 6,22 kN + transferencia 2,84 kN; m·a·h/L da 2,85 kN (diferencia ≈ 0,3 %). La aerodinámica domina a esa velocidad; en un turismo (sin carga aerodinámica) solo quedarían estática y transferencia. Ampliación: ¿qué pasaría en una frenada a 100 km/h, donde la carga aerodinámica es ≈ 7 veces menor?',
  steps: [
    { type: 'info', text: '<p>Usaremos el <b>piloto automático</b> para que la frenada sea siempre igual. El botón carga el setup de serie, activa el piloto y coloca el coche 400 m antes de meta.</p><p>La telemetría graba la carga vertical de cada rueda (F<sub>z</sub>), la carga aerodinámica y la deceleración cada 2 m.</p>', actions: [prep('Preparar: setup de serie y vuelta lanzada', null, true)] },
    { type: 'predict', key: 'dfz', question: 'En la frenada de la curva 1 (unos 4 g), ¿cuánta carga extra recibe el eje delantero solo por la transferencia (sin contar la aerodinámica)?', options: P_DFZ, answer: dfzAns },
    {
      type: 'task', text: 'Deja que el piloto automático complete una vuelta válida (≈ 90 s a ×1; puedes poner ×4 arriba) o pulsa «Vuelta instantánea», que la simula de golpe con la misma física.',
      actions: [QUICK],
      check: api => lapTask(api, () => true, ''),
      record: (api, ctx) => {
        const lap = findLap(api, () => true), T1 = M.cornerByTag(api.corners, 'T1');
        const b = M.brakingPeak(lap, api.p, 0, T1.s);
        ctx.k.decel = b.decel; ctx.k.formula = b.dFzFormula;
        rec(ctx, 'v', 'Velocidad en la zona de máxima frenada (T1)', b.v, 'km/h', 0);
        rec(ctx, 'axG', 'Deceleración media en esa zona', b.axG, 'g', 2);
        rec(ctx, 'Ffront', 'Carga total en el eje delantero', b.Ffront, 'N', 0);
        rec(ctx, 'staticF', 'Carga estática delantera (parado)', b.staticF, 'N', 0);
        rec(ctx, 'downF', 'Carga aerodinámica delantera', b.downF, 'N', 0);
        rec(ctx, 'dFzMeas', 'Transferencia medida (total − estática − aero)', b.dFzMeas, 'N', 0);
      },
    },
    {
      type: 'info',
      text: ctx => `<p>En la zona de máxima frenada de la T1 (a ${f(val(ctx, 'v'), 0)} km/h, ${f(val(ctx, 'axG'), 2)} g) el eje delantero soporta <b>${f(val(ctx, 'Ffront'), 0)} N</b>. ¿De dónde sale?</p>` +
        `<p>· Peso estático (el 45 % de m·g): ${f(val(ctx, 'staticF'), 0)} N<br>· Carga aerodinámica delantera: ${f(val(ctx, 'downF'), 0)} N<br>· Lo que queda es la transferencia: <b>${f(val(ctx, 'dFzMeas'), 0)} N</b></p>`,
    },
    {
      type: 'question', key: 'formula', kind: 'number', unit: 'N', tol: 0.03,
      text: (ctx, api) => `Calcula la transferencia con la fórmula, usando m = ${api.p.m} kg, h = ${f(api.p.hcg, 2)} m, L = ${f(api.p.L, 2)} m y la deceleración medida a = ${f(ctx.k.decel, 1)} m/s² (${f(val(ctx, 'axG'), 2)} g). ¿Cuánto vale ΔF<sub>z</sub>?`,
      answer: (ctx, api) => api.p.m * ctx.k.decel * api.p.hcg / api.p.L,
      explain: (ctx, api) => { const F = api.p.m * ctx.k.decel * api.p.hcg / api.p.L, m = val(ctx, 'dFzMeas'); return `ΔF<sub>z</sub> = ${api.p.m} · ${f(ctx.k.decel, 1)} · ${f(api.p.hcg, 2)} / ${f(api.p.L, 2)} ≈ ${f(F, 0)} N. La simulación mide ${f(m, 0)} N (${sg(100 * (m - F) / F, 1)} %): el modelo completo, con suspensiones, neumáticos y cabeceo, cumple la fórmula de la estática.`; },
    },
    {
      type: 'question', key: 'h025', kind: 'number', unit: 'N', tol: 0.03,
      text: 'Si el centro de gravedad estuviera 5 cm más bajo (h = 0,25 m), con la misma deceleración, ¿cuánta carga se transferiría?',
      answer: (ctx, api) => api.p.m * ctx.k.decel * 0.25 / api.p.L,
      explain: 'La transferencia es proporcional a h: un 17 % menos. Por eso los monoplazas llevan el CdG lo más bajo posible: las cuatro ruedas trabajan más parejas y, como el neumático rinde peor cuanto más desigual es la carga, el coche agarra más en conjunto.',
    },
    { type: 'question', key: 'share', kind: 'choice', options: P_SHARE, answer: shareAns, text: 'En esa frenada, ¿qué aporta más carga al eje delantero?', explain: 'A alta velocidad la carga aerodinámica crece con v² y llega a superar al propio peso del coche. Por eso un monoplaza puede frenar a casi 4 g y un turismo a algo más de 1 g.' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'dfz', P_DFZ, dfzAns(ctx))}</p><p>La transferencia de carga es pura estática: m·a·h/L. Lo que la hace grande es la deceleración, y lo que permite una deceleración tan alta es la aerodinámica, que a ${f(val(ctx, 'v'), 0)} km/h aporta ${f(val(ctx, 'downF') / 1000, 1)} kN solo delante. En una frenada lenta la aerodinámica casi desaparece y la transferencia pasa a ser lo dominante.</p>`,
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 2
const P_ARB = ['Más subvirador (se va de morro)', 'Más sobrevirador (se va de cola)', 'Igual: la barra no cambia el agarre total'];
const P_BAL2 = ['Menos subvirador (o neutro) que el de serie', 'Claramente sobrevirador', 'Más subvirador que el de serie'];
const arbAns = ctx => { const d = val(ctx, 'bal1') - val(ctx, 'bal0'); return d > 0.2 ? 0 : d < -0.2 ? 1 : 2; };
const bal2Ans = ctx => { const b = val(ctx, 'bal2'), b0 = val(ctx, 'bal0'); return b >= b0 ? 2 : b < -3 ? 1 : 0; };
const recArb = (api, ctx, n, label) => {
  const a = api.analysis(api.setup());
  rec(ctx, 'lltd' + n, `LLTD delantera · ${label}`, a.rep.lltd * 100, '%', 1);
  rec(ctx, 'bal' + n, `Balance a 90 km/h · ${label} (+ = subvira)`, a.rep.ay[0].balance * 100, '%', 1);
  ctx.k['vTop' + n] = a.rep.vTop; ctx.k['clA' + n] = a.rep.aero250.clA; ctx.k['est' + n] = a.lapTime;
};

const barras = {
  id: 'vd-barras', title: 'Barras estabilizadoras y balance', level: 'Medio', minutes: 15,
  goal: 'Ver cómo las barras estabilizadoras reparten la transferencia de carga lateral entre los dos ejes (LLTD) y cómo eso vuelve al coche más subvirador o más sobrevirador, sin tocar la aerodinámica.',
  theory: 'En curva se transfiere carga de las ruedas interiores a las exteriores. El total depende de la masa, la aceleración lateral y la altura del CdG, pero la parte que se lleva cada eje depende de su rigidez al balanceo (muelles + barra). Un neumático cargado de forma desigual agarra menos en conjunto, así que el eje que se lleva más transferencia llega antes a su límite: si es el delantero, el coche subvira.',
  teacher: 'Modelo cuasi-estático por eje. De serie: LLTD 52,0 %, balance a 90 km/h +4,8 % (ligeramente subvirador). Barra delantera 350: LLTD 54,6 %, balance +5,4 %. Delantera 50 / trasera 250: LLTD 46,1 %, balance +3,5 % (casi neutro). Ni la velocidad punta ni el ClA cambian: las barras no actúan cuando el coche sube y baja entero (bote), solo al inclinarse. Para ver el efecto en pista, comparar el ángulo de volante en la T5 o la T10 en la telemetría.',
  steps: [
    {
      type: 'task', text: 'Empieza con el setup de serie (si has hecho cambios, el botón lo restaura).',
      actions: [{ label: 'Volver al setup de serie', run: api => { api.resetSetup(); return 'Setup de serie cargado.'; } }],
      check: api => (M.sameSetup(api.setup(), api.defaults()) ? { ok: true, msg: 'Setup de serie' } : { ok: false, msg: 'El setup actual no es el de serie.' }),
      record: (api, ctx) => recArb(api, ctx, 0, 'serie'),
    },
    { type: 'predict', key: 'arb', question: 'Si endureces mucho la barra delantera (de 150 a 350 N/mm), en una curva lenta (90 km/h) el coche será…', options: P_ARB, answer: arbAns },
    {
      type: 'task', text: 'Sube la <b>barra estabilizadora delantera</b> a 350 N/mm o más. Deja todo lo demás como está.',
      controls: (ctx, api) => [ctl(api, 'arbF')],
      check: api => { const s = api.setup(); if (s.arbF < 350) return { ok: false, msg: `Barra delantera: ${s.arbF} N/mm (hace falta 350 o más).` }; return onlyDiffers(s, api.defaults(), ['arbF']) ? { ok: true, msg: `Barra delantera a ${s.arbF} N/mm` } : { ok: false, msg: 'Cambia solo la barra delantera (el resto, como el de serie).' }; },
      record: (api, ctx) => recArb(api, ctx, 1, 'barra del. dura'),
    },
    {
      type: 'question', key: 'dl', kind: 'number', unit: 'puntos', tolAbs: 0.3,
      text: ctx => `La LLTD delantera era ${f(val(ctx, 'lltd0'), 1)} % y ahora es ${f(val(ctx, 'lltd1'), 1)} %. ¿Cuántos puntos ha subido?`,
      answer: ctx => val(ctx, 'lltd1') - val(ctx, 'lltd0'),
      explain: 'Más rigidez de balanceo delante → el eje delantero se lleva una parte mayor de la transferencia lateral → pierde agarre antes que el trasero.',
    },
    {
      type: 'task', text: 'Ahora al revés: <b>barra delantera a 50 N/mm o menos</b> y <b>trasera a 250 N/mm o más</b>.',
      controls: (ctx, api) => [ctl(api, 'arbF'), ctl(api, 'arbR')],
      check: api => { const s = api.setup(); if (s.arbF > 50 || s.arbR < 250) return { ok: false, msg: `Ahora: delantera ${s.arbF}, trasera ${s.arbR} N/mm (hace falta ≤ 50 y ≥ 250).` }; return onlyDiffers(s, api.defaults(), ['arbF', 'arbR']) ? { ok: true, msg: `Delantera ${s.arbF} · trasera ${s.arbR} N/mm` } : { ok: false, msg: 'Cambia solo las dos barras (el resto, como el de serie).' }; },
      record: (api, ctx) => recArb(api, ctx, 2, 'del. blanda / tras. dura'),
    },
    { type: 'question', key: 'bal2', kind: 'choice', options: P_BAL2, answer: bal2Ans, text: ctx => `Con la barra delantera blanda y la trasera dura, la LLTD delantera baja a ${f(val(ctx, 'lltd2'), 1)} %. Según el modelo, ¿cómo queda el coche a 90 km/h?`, explain: ctx => `Balance a 90 km/h: serie ${sg(val(ctx, 'bal0'))} %, ahora ${sg(val(ctx, 'bal2'))} % (${balWord(val(ctx, 'bal2') / 100)}). Positivo = el eje trasero tiene más margen que el delantero (subvira).` },
    { type: 'question', key: 'vtop', kind: 'choice', options: ['Sí, bastante', 'Prácticamente nada'], answer: ctx => (Math.abs(ctx.k.vTop2 - ctx.k.vTop0) < 0.5 && Math.abs(ctx.k.clA2 - ctx.k.clA0) < 0.01 ? 1 : 0), text: '¿Han cambiado la velocidad punta o la carga aerodinámica al tocar las barras?', explain: ctx => `Velocidad punta ${f(ctx.k.vTop0, 1)} → ${f(ctx.k.vTop2, 1)} km/h, ClA ${f(ctx.k.clA0, 2)} → ${f(ctx.k.clA2, 2)} m². Las barras solo trabajan cuando el coche se inclina: por eso son la herramienta fina para ajustar el balance sin tocar la aerodinámica.` },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'arb', P_ARB, arbAns(ctx))}</p><p>Tiempo estimado por el modelo: serie ${fmtLap(ctx.k.est0)}, barra delantera dura ${fmtLap(ctx.k.est1)} (${sg(ctx.k.est1 - ctx.k.est0, 2)} s), delantera blanda y trasera dura ${fmtLap(ctx.k.est2)} (${sg(ctx.k.est2 - ctx.k.est0, 2)} s).</p><p>Regla práctica: para quitar subviraje en curva lenta, ablanda la barra delantera o endurece la trasera; sin pasarse, porque una trasera demasiado dura resta tracción a la salida de las curvas.</p>`,
      actions: [{ label: 'Volver al setup de serie', run: api => { api.resetSetup(); return 'Setup de serie cargado.'; } }],
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 3
const P_BEST = ['Poca carga (2/2): más velocidad punta', 'Mucha carga (11/14): más velocidad en curva', 'Casi igual (menos de 0,3 s de diferencia)'];
const P_WHERE = ['En la curva 3 (rápida, unos 180 km/h)', 'En la curva 10 (lenta, unos 80 km/h)', 'Igual en las dos'];
const bestAns = ctx => { const d = val(ctx, 'tA') - val(ctx, 'tB'); return Math.abs(d) < 0.3 ? 2 : d > 0 ? 1 : 0; };
const whereAns = ctx => { const g3 = val(ctx, 'T3B') / val(ctx, 'T3A') - 1, g10 = val(ctx, 'T10B') / val(ctx, 'T10A') - 1; return Math.abs(g3 - g10) < 0.01 ? 2 : g3 > g10 ? 0 : 1; };
const recAero = (api, ctx, X, lap, label) => {
  const T3 = M.cornerByTag(api.corners, 'T3'), T10 = M.cornerByTag(api.corners, 'T10');
  rec(ctx, 't' + X, `Tiempo de vuelta · ${label}`, lap.time, 's', 3);
  rec(ctx, 'vmax' + X, `Velocidad punta · ${label}`, M.maxSpeed(lap), 'km/h', 1);
  rec(ctx, 'T3' + X, `Paso por la curva 3 · ${label}`, M.minSpeedNear(lap, T3.s), 'km/h', 1);
  rec(ctx, 'T10' + X, `Paso por la curva 10 · ${label}`, M.minSpeedNear(lap, T10.s), 'km/h', 1);
};

const aero = {
  id: 'vd-aero', title: 'Carga aerodinámica contra velocidad punta', level: 'Medio', minutes: 20,
  goal: 'Comparar dos vueltas reales, con poca y con mucha carga aerodinámica, y averiguar dónde se gana y dónde se pierde tiempo.',
  theory: 'La carga (downforce) y la resistencia crecen con el cuadrado de la velocidad: <span class="lab-formula">F = ½·ρ·v²·C·A</span>. Más ángulo de alerón da más carga (más velocidad en curva, frenadas más cortas) pero también más resistencia (menos velocidad punta). Qué compensa depende del circuito.',
  teacher: 'Setup de serie salvo alerones. Poca carga (2/2): 89,83 s, punta 302 km/h, T3 168 km/h, T10 76 km/h. Mucha carga (11/14): 87,65 s, punta 278 km/h, T3 188 km/h, T10 79 km/h. Se pierden ≈ 24 km/h de punta pero se ganan ≈ 2,2 s: Montmeló premia la carga. La ganancia relativa es mucho mayor en la curva rápida (≈ 12 % frente a ≈ 4 %) porque la carga va con v². Ampliación: ¿qué pasaría en un circuito de rectas largas como Monza?',
  steps: [
    { type: 'predict', key: 'best', question: '¿Qué configuración dará mejor tiempo de vuelta en Montmeló?', options: P_BEST, answer: bestAns },
    { type: 'predict', key: 'where', question: '¿En qué curva crees que la carga aerodinámica ayudará más (en proporción)?', options: P_WHERE, answer: whereAns },
    {
      type: 'task', text: 'Pon los alerones en <b>poca carga</b> (delantero ≤ 3 y trasero ≤ 3) y completa una vuelta válida con el piloto automático.',
      controls: (ctx, api) => [ctl(api, 'frontWing'), ctl(api, 'rearWing')],
      actions: [prep('Poner poca carga (2/2)', { frontWing: 2, rearWing: 2 }), QUICK],
      check: api => lapTask(api, s => s.frontWing <= 3 && s.rearWing <= 3, 'Alerones: delantero ≤ 3 y trasero ≤ 3 (o pulsa «Poner poca carga»).'),
      record: (api, ctx) => { const lap = findLap(api, s => s.frontWing <= 3 && s.rearWing <= 3); ctx.k.setupA = lap.setup; ctx.k.planA = lap.plan; recAero(api, ctx, 'A', lap, 'poca carga'); },
    },
    {
      type: 'task', text: 'Ahora <b>mucha carga</b> (delantero ≥ 10 y trasero ≥ 13), sin tocar nada más, y otra vuelta válida.',
      controls: (ctx, api) => [ctl(api, 'frontWing'), ctl(api, 'rearWing')],
      actions: [prep('Poner mucha carga (11/14)', { frontWing: 11, rearWing: 14 }), QUICK],
      check: (api, ctx) => lapTask(api, (s, plan) => s.frontWing >= 10 && s.rearWing >= 13 && onlyDiffers(s, ctx.k.setupA, ['frontWing', 'rearWing']) && plan === ctx.k.planA, 'Alerones: delantero ≥ 10 y trasero ≥ 13, con el resto igual que en la vuelta anterior.'),
      record: (api, ctx) => { const lap = findLap(api, (s, plan) => s.frontWing >= 10 && s.rearWing >= 13 && onlyDiffers(s, ctx.k.setupA, ['frontWing', 'rearWing']) && plan === ctx.k.planA); recAero(api, ctx, 'B', lap, 'mucha carga'); },
    },
    { type: 'question', key: 'dv', kind: 'number', unit: 'km/h', tolAbs: 1.5, text: '¿Cuántos km/h de velocidad punta se pierden con mucha carga?', answer: ctx => val(ctx, 'vmaxA') - val(ctx, 'vmaxB'), explain: 'Más ángulo de alerón = más resistencia. La velocidad punta llega cuando la potencia del motor se iguala con la que consume la resistencia (½·ρ·v³·CdA).' },
    { type: 'question', key: 'dT3', kind: 'number', unit: 'km/h', tolAbs: 1.5, text: '¿Y cuántos km/h se ganan en el paso por la curva 3?', answer: ctx => val(ctx, 'T3B') - val(ctx, 'T3A') },
    { type: 'question', key: 'dt', kind: 'number', unit: 's', tolAbs: 0.05, text: '¿Cuántos segundos de diferencia hay en la vuelta? (poca carga − mucha carga)', answer: ctx => val(ctx, 'tA') - val(ctx, 'tB') },
    {
      type: 'conclusion',
      text: ctx => { const g3 = 100 * (val(ctx, 'T3B') / val(ctx, 'T3A') - 1), g10 = 100 * (val(ctx, 'T10B') / val(ctx, 'T10A') - 1), r = (val(ctx, 'T3A') / val(ctx, 'T10A')) ** 2; return `<p>${predLine(ctx, 'best', P_BEST, bestAns(ctx))}<br>${predLine(ctx, 'where', P_WHERE, whereAns(ctx))}</p><p>Con mucha carga se gana un ${f(g3, 1)} % de velocidad en la curva 3 y solo un ${f(g10, 1)} % en la curva 10. La razón es v²: a la velocidad de la curva 3 la carga aerodinámica es unas ${f(r, 1)} veces mayor que en la 10, así que los alerones tienen mucho más con qué trabajar.</p><p>En Montmeló, con muchas curvas rápidas, compensa la carga; en un circuito de rectas largas el resultado podría ser el contrario. Puedes comparar las dos vueltas en la telemetría (pestaña Vueltas: A y B).</p>`; },
      actions: [{ label: 'Volver al setup de serie', run: api => { api.resetSetup(); return 'Setup de serie cargado.'; } }],
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 4
const P_70 = ['Las delanteras', 'Las traseras', 'Igual las dos'];
const slipAns = (ctx, n) => { const F = Math.abs(val(ctx, 'sF' + n)), R = Math.abs(val(ctx, 'sR' + n)); return Math.abs(F - R) < 0.3 ? 2 : F > R ? 0 : 1; };
const recBrk = (api, ctx, n, lap, label) => {
  const T1 = M.cornerByTag(api.corners, 'T1'), b = M.brakingPeak(lap, api.p, 0, T1.s);
  rec(ctx, 't' + n, `Tiempo de vuelta · ${label}`, lap.time, 's', 3);
  rec(ctx, 'ax' + n, `Deceleración máxima en la T1 · ${label}`, b.axG, 'g', 2);
  rec(ctx, 'bs' + n, `Inicio de la frenada de la T1 · ${label}`, M.brakeStart(lap, T1.s), 'm', 0);
  rec(ctx, 'sF' + n, `Deslizamiento máx. delantero · ${label}`, M.minSlip(lap, 'kF', 0, T1.s), '%', 1);
  rec(ctx, 'sR' + n, `Deslizamiento máx. trasero · ${label}`, M.minSlip(lap, 'kR', 0, T1.s), '%', 1);
  return b;
};
const biasLap = (api, test) => findLap(api, s => test(s.brakeBias) && onlyDiffers(s, api.defaults(), ['brakeBias']));

const frenos = {
  id: 'vd-frenos', title: 'Reparto de frenada', level: 'Medio', minutes: 20,
  goal: 'Encontrar el reparto de frenada ideal a partir de las cargas medidas y ver qué pasa cuando se pone demasiado delante o demasiado detrás.',
  theory: 'El reparto de frenada fija qué parte de la fuerza de frenado hace el eje delantero. Lo ideal es que coincida con el reparto de carga vertical durante la frenada: así los dos ejes llegan a la vez a su límite de adherencia. Con más reparto delante deslizan antes las delanteras (el coche no gira, pero es estable); con más detrás deslizan antes las traseras y el coche puede cruzarse.',
  teacher: 'Valores con el setup de serie (60 %): reparto de carga en la frenada de la T1 ≈ 60,8 %, reparto ideal del modelo a 250 km/h 61,0 %. Con 70 %: deslizamiento delantero ≈ −9,8 % y trasero ≈ −2,2 %, deceleración máx. 3,55 g (frente a 3,97), frena ≈ 12 m antes, +0,39 s. Con 52 %: −4,2 % / −5,0 %, 3,61 g, +0,53 s. El piloto automático frena al límite del eje que satura primero, por eso con mal reparto frena menos fuerte en total.',
  steps: [
    {
      type: 'task', text: 'Primero, una vuelta de referencia con el <b>setup de serie</b> (reparto 60 % delante).',
      actions: [prep('Setup de serie y vuelta lanzada', null, true), QUICK],
      check: api => lapTask(api, s => M.sameSetup(s, api.defaults()), 'El setup actual no es el de serie (pulsa el primer botón).'),
      record: (api, ctx) => { const lap = findLap(api, s => M.sameSetup(s, api.defaults())); const b = recBrk(api, ctx, 60, lap, '60 %'); ctx.k.Ff = b.Ffront; ctx.k.Fr = b.Frear; ctx.k.share = b.frontShare * 100; ctx.k.ideal = api.analysis(api.defaults()).rep.brk250.idealBias; },
    },
    {
      type: 'question', key: 'ideal', kind: 'number', unit: '%', tolAbs: 0.6,
      text: ctx => `En la frenada más fuerte de la T1 el eje delantero soporta ${f(ctx.k.Ff, 0)} N y el trasero ${f(ctx.k.Fr, 0)} N. Para que los dos ejes lleguen a la vez a su límite, ¿qué porcentaje de la frenada debería hacer el eje delantero?`,
      answer: ctx => ctx.k.share,
      explain: ctx => `Reparto ideal = carga delantera / carga total = ${f(ctx.k.share, 1)} %. El modelo cuasi-estático da ${f(ctx.k.ideal, 1)} % a 250 km/h. El de serie (60 %) está muy cerca: por eso es el más rápido.`,
    },
    { type: 'predict', key: 'p70', question: 'Con un reparto del 70 % delante (más que el ideal), ¿qué ruedas deslizarán más al frenar?', options: P_70, answer: ctx => slipAns(ctx, 70) },
    {
      type: 'task', text: 'Pon el <b>reparto de frenada en 70 %</b> (solo eso) y da una vuelta válida.',
      controls: (ctx, api) => [ctl(api, 'brakeBias')],
      actions: [prep('Poner 70 %', { brakeBias: 70 }), QUICK],
      check: api => lapTask(api, s => s.brakeBias >= 69.5 && onlyDiffers(s, api.defaults(), ['brakeBias']), 'Reparto de frenada ≥ 69,5 % y el resto del setup de serie.'),
      record: (api, ctx) => recBrk(api, ctx, 70, biasLap(api, b => b >= 69.5), '70 %'),
    },
    {
      type: 'task', text: 'Ahora el extremo contrario: <b>reparto en 52 %</b> y otra vuelta válida.',
      controls: (ctx, api) => [ctl(api, 'brakeBias')],
      actions: [prep('Poner 52 %', { brakeBias: 52 }), QUICK],
      check: api => lapTask(api, s => s.brakeBias <= 52.5 && onlyDiffers(s, api.defaults(), ['brakeBias']), 'Reparto de frenada ≤ 52,5 % y el resto del setup de serie.'),
      record: (api, ctx) => recBrk(api, ctx, 52, biasLap(api, b => b <= 52.5), '52 %'),
    },
    { type: 'question', key: 's52', kind: 'choice', options: P_70, answer: ctx => slipAns(ctx, 52), text: 'Con un 52 % delante, ¿qué ruedas deslizan más en la frenada de la T1?', explain: ctx => `Deslizamiento máximo delantero/trasero: con 70 % ${f(val(ctx, 'sF70'), 1)} / ${f(val(ctx, 'sR70'), 1)} %; con 52 % ${f(val(ctx, 'sF52'), 1)} / ${f(val(ctx, 'sR52'), 1)} %. El eje que frena «de más» respecto a su carga es el que desliza.` },
    { type: 'question', key: 'dbs', kind: 'number', unit: 'm', tolAbs: 2.5, text: '¿Cuántos metros antes empieza a frenar en la T1 con un 70 % respecto al reparto de serie?', answer: ctx => val(ctx, 'bs60') - val(ctx, 'bs70'), explain: ctx => `Con un eje que llega antes al límite, la deceleración máxima baja de ${f(val(ctx, 'ax60'), 2)} g a ${f(val(ctx, 'ax70'), 2)} g, y hay que empezar a frenar antes.` },
    { type: 'question', key: 'why', kind: 'choice', options: ['Porque un eje llega a su límite antes que el otro y el otro se queda sin aprovechar: la frenada total es menor', 'Porque los frenos se calientan más', 'Porque el coche pesa más'], answer: 0, text: '¿Por qué los dos repartos extremos son más lentos que el de serie?' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'p70', P_70, slipAns(ctx, 70))}</p><p>Tiempos de vuelta: 60 % ${fmtLap(val(ctx, 't60'))}, 70 % ${fmtLap(val(ctx, 't70'))} (${sg(val(ctx, 't70') - val(ctx, 't60'), 2)} s), 52 % ${fmtLap(val(ctx, 't52'))} (${sg(val(ctx, 't52') - val(ctx, 't60'), 2)} s).</p><p>El reparto ideal es el de las cargas en la frenada (≈ ${f(ctx.k.share, 0)} %). En la práctica se deja un poco más delante: si se equivoca, el coche se va recto en vez de cruzarse, que es mucho más seguro.</p>`,
      actions: [{ label: 'Volver al setup de serie', run: api => { api.resetSetup(); return 'Setup de serie cargado.'; } }],
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 5
const P_EDIT = ['Mejora', 'Empeora menos de 0,2 s', 'Empeora más de 0,2 s'];
const editAns = ctx => { const d = val(ctx, 'tE') - val(ctx, 'tRef'); return d < 0 ? 0 : d < 0.2 ? 1 : 2; };
/** Mayor desplazamiento respecto a la trazada óptima de los puntos de control cerca de la curva 10. */
function editNearT10(api) {
  const T10 = M.cornerByTag(api.corners, 'T10'), Lt = api.live().L;
  let best = 0;
  for (const h of api.plan().handles) if (cdist(h.s, T10.s, Lt) < 100) { const d = h.n - api.baseOffsetAt(h.s); if (Math.abs(d) > Math.abs(best)) best = d; }
  return best;
}

const trazada = {
  id: 'vd-trazada', title: 'Radio de curva, velocidad y trazada', level: 'Avanzado', minutes: 20,
  goal: 'Relacionar la velocidad de paso por curva con su radio y comprobar, con el editor de trazada, cuánto cuesta salirse de la trazada óptima.',
  theory: 'Para girar hace falta una fuerza lateral m·v²/R, y el neumático da como mucho ≈ μ·m·g. Igualándolas, la velocidad máxima es <span class="lab-formula">v = √(μ·g·R)</span>: el doble de radio permite ≈ 1,4 veces más velocidad. La trazada ideal usa todo el ancho de la pista para que el radio sea el mayor posible.',
  teacher: 'La T10 (La Caixa) tiene R ≈ 31 m en la línea central: con μ = 1,6 salen ≈ 80 km/h y la simulación pasa a ≈ 77,5 km/h (la trazada abre el radio, hay algo de carga aerodinámica y el μ real baja con la carga). Mover el vértice 2 m hacia el centro de la pista cuesta ≈ +0,26 s en vuelta real (el modelo cuasi-estático predice +0,27 s). Mover hacia dentro más allá del piano invalida la vuelta por límites de pista.',
  steps: [
    { type: 'question', key: 'v10', kind: 'number', unit: 'km/h', tol: 0.03, text: (ctx, api) => `Con μ = 1,6 y sin aerodinámica, ¿a qué velocidad máxima (en km/h) se puede tomar la curva 10, que tiene R ≈ ${f(M.cornerByTag(api.corners, 'T10').radius, 0)} m en el centro de la pista?`, answer: (ctx, api) => Math.sqrt(1.6 * 9.81 * M.cornerByTag(api.corners, 'T10').radius) * 3.6, explain: (ctx, api) => `v = √(1,6 · 9,81 · ${f(M.cornerByTag(api.corners, 'T10').radius, 0)}) = ${f(Math.sqrt(1.6 * 9.81 * M.cornerByTag(api.corners, 'T10').radius), 1)} m/s ≈ ${f(Math.sqrt(1.6 * 9.81 * M.cornerByTag(api.corners, 'T10').radius) * 3.6, 0)} km/h.` },
    {
      type: 'task', text: 'Necesitamos una vuelta de referencia con la <b>trazada óptima</b> (sin puntos editados).',
      actions: [{ label: 'Quitar mis cambios de trazada', run: api => { api.clearLine(); return 'Trazada óptima restaurada.'; } }, prep('Piloto automático y vuelta lanzada'), QUICK],
      check: api => lapTask(api, (s, plan, lap) => (lap ? lap.planInfo.line === 0 : api.plan().handles.length === 0), 'Hay puntos editados en la trazada: quítalos con el primer botón.'),
      record: (api, ctx) => {
        const lap = findLap(api, (s, plan, l) => l.planInfo.line === 0);
        ctx.k.setupRef = lap.setup; ctx.k.estRef = api.analysis(lap.setup).lapTime;
        rec(ctx, 'tRef', 'Tiempo de vuelta · trazada óptima', lap.time, 's', 3);
        rec(ctx, 'vRef', 'Paso por la curva 10 · trazada óptima', M.minSpeedNear(lap, M.cornerByTag(api.corners, 'T10').s), 'km/h', 1);
      },
    },
    { type: 'question', key: 'cmp', kind: 'choice', options: ['La trazada usa un radio mayor que el de la línea central, hay algo de carga aerodinámica y el μ real del neumático no es fijo', 'Porque la simulación está mal', 'Porque el piloto automático frena de más'], answer: 0, text: ctx => `La simulación pasa por la curva 10 a ${f(val(ctx, 'vRef'), 1)} km/h. ¿Por qué no coincide exactamente con tu cálculo?`, explain: 'La fórmula es un modelo de un solo punto con μ constante; la simulación tiene neumáticos con sensibilidad a la carga, transferencia de carga entre ruedas, aerodinámica y una trazada que no sigue la línea central.' },
    { type: 'predict', key: 'edit', question: 'Si mueves la trazada unos 2 m en el vértice de la curva 10, el tiempo de vuelta…', options: P_EDIT, answer: editAns },
    {
      type: 'task', text: 'Abre el <b>editor de trazada</b>, arrastra el punto más cercano al vértice de la curva 10 al menos 1 m y sal del editor. Después vuelve a esta pestaña. (Si lo prefieres, el segundo botón lo hace por ti: 2 m hacia el centro de la pista.)',
      actions: [
        { label: 'Abrir el editor de trazada', run: api => { api.editLine(); return ''; } },
        { label: 'Hazlo por mí (2 m)', run: api => { const T = M.cornerByTag(api.corners, 'T10'), n0 = api.baseOffsetAt(T.s), Lt = api.live().L; api.applyPlan({ ...api.plan(), handles: [...api.plan().handles.filter(h => cdist(h.s, T.s, Lt) > 30), { s: T.s, n: n0 - 2 * Math.sign(n0), R: 40 }] }); return 'Punto de control añadido en el vértice de la curva 10, 2 m hacia el centro de la pista.'; } },
      ],
      check: api => { const d = editNearT10(api); return Math.abs(d) >= 1 ? { ok: true, msg: `Trazada movida ${f(Math.abs(d), 1)} m en la curva 10` } : { ok: false, msg: 'Todavía no hay ningún punto movido 1 m o más cerca de la curva 10.' }; },
    },
    {
      type: 'task', text: 'Ahora una vuelta válida con la trazada modificada (mismo setup que la de referencia).',
      actions: [prep('Piloto automático y vuelta lanzada'), QUICK],
      check: (api, ctx) => lapTask(api, (s, plan) => plan === api.planKey() && Math.abs(editNearT10(api)) >= 1 && M.sameSetup(s, ctx.k.setupRef), 'La trazada o el setup han cambiado: necesitas la modificación de la curva 10 y el mismo setup que en la vuelta de referencia.'),
      record: (api, ctx) => {
        const lap = findLap(api, (s, plan) => plan === api.planKey() && M.sameSetup(s, ctx.k.setupRef));
        ctx.k.dn = editNearT10(api); ctx.k.estE = api.analysis(lap.setup).lapTime;
        rec(ctx, 'tE', 'Tiempo de vuelta · trazada editada', lap.time, 's', 3);
        rec(ctx, 'vE', 'Paso por la curva 10 · trazada editada', M.minSpeedNear(lap, M.cornerByTag(api.corners, 'T10').s), 'km/h', 1);
      },
    },
    { type: 'question', key: 'dt', kind: 'number', unit: 's', tolAbs: 0.03, text: '¿Cuánto tiempo pierdes (o ganas) con la trazada modificada? (editada − referencia, en segundos)', answer: ctx => val(ctx, 'tE') - val(ctx, 'tRef'), explain: ctx => `El modelo cuasi-estático predecía ${sg(ctx.k.estE - ctx.k.estRef, 2)} s; la vuelta completa da ${sg(val(ctx, 'tE') - val(ctx, 'tRef'), 2)} s.` },
    { type: 'question', key: 'why', kind: 'choice', options: ['Porque abriendo la curva el radio es mayor y se puede ir más rápido', 'Porque el piano está prohibido', 'Porque el piloto automático no sabe ir por dentro'], answer: 0, text: '¿Por qué la trazada óptima no va pegada al interior durante toda la curva?' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'edit', P_EDIT, editAns(ctx))}</p><p>Mover el vértice ${f(Math.abs(ctx.k.dn), 1)} m cambió el paso por la curva 10 de ${f(val(ctx, 'vRef'), 1)} a ${f(val(ctx, 'vE'), 1)} km/h y la vuelta en ${sg(val(ctx, 'tE') - val(ctx, 'tRef'), 2)} s. Una curva lenta como la 10 va seguida de una recta: perder velocidad a la salida se paga durante toda la recta siguiente.</p>`,
      actions: [{ label: 'Restaurar la trazada óptima', run: api => { api.clearLine(); return 'Trazada óptima restaurada.'; } }],
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 6
// Del túnel a la pista: un alerón delantero diseñado en AeroLab (red de vórtices) montado en el coche.
const P_TUNEL = ['Más rápida', 'Más lenta', 'Casi igual (menos de 0,1 s de diferencia)'];
const P_BAL = ['Más sobreviraje: el morro lleva más parte de la carga', 'Más subviraje: el morro lleva menos parte de la carga', 'Prácticamente nada (cambio menor de 0,5 puntos)'];
const tunelAns = ctx => { const d = val(ctx, 'tK') - val(ctx, 'tR'); return Math.abs(d) < 0.1 ? 2 : d < 0 ? 0 : 1; };
const balAns = ctx => { const d = val(ctx, 'balK') - val(ctx, 'balR'); return Math.abs(d) < 0.5 ? 2 : d > 0 ? 0 : 1; };
const F2_FRONT = { planform: 'rect', span: 1.6, chord: 0.45, taper: 1, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.085 };
const kitLap = ctx => (s => !!(s.aeroKit && s.aeroKit.front && s.aeroKit.front.created === ctx.k.wingId && !s.aeroKit.rear));
const recTunel = (api, ctx, X, lap, label) => {
  const T3 = M.cornerByTag(api.corners, 'T3');
  const a = api.analysis(lap.setup).rep.aero250;
  rec(ctx, 't' + X, `Tiempo de vuelta · ${label}`, lap.time, 's', 3);
  rec(ctx, 'v' + X, `Velocidad punta · ${label}`, M.maxSpeed(lap), 'km/h', 1);
  rec(ctx, 'T3' + X, `Paso por la curva 3 · ${label}`, M.minSpeedNear(lap, T3.s), 'km/h', 1);
  rec(ctx, 'bal' + X, `Balance aero a 250 km/h · ${label}`, a.balance * 100, '% del.', 1);
};

const tunel = {
  id: 'vd-tunel', title: 'Del túnel a la pista: un alerón de AeroLab en el coche', level: 'Avanzado', minutes: 25,
  goal: 'Diseñar un alerón delantero en AeroLab (pestaña Ala 3D), montarlo en el monoplaza y medir en una vuelta real qué cambia: tiempo, velocidad punta y balance.',
  theory: 'Un alerón se resume, para el coche, en dos números que dependen de la altura al suelo: la carga C<sub>L</sub>A y la resistencia C<sub>D</sub>A (en m²; la fuerza es ½·ρ·v²·C·A). AeroLab los calcula con la red de vórtices, que incluye el efecto suelo; VD-Sim los usa en lugar de los del alerón de serie y el alerón sigue la altura del morro en cada instante. Más carga delante mejora el paso por curva y adelanta el balance; más resistencia cuesta velocidad punta.',
  teacher: 'Con el «delantero tipo fórmula» (1,6 × 0,45 m, 6412, α = 6°, 8,5 cm del suelo, placas de 0,15 m, c_d0 = 0,025): C_LA ≈ 1,02 y C_DA ≈ 0,058 m² frente a 1,01 y 0,081 del de serie; la vuelta baja de 88,35 a ≈ 88,26 s y la punta sube ≈ 2 km/h, casi todo por la menor resistencia (la de serie incluye una estimación más conservadora). La conexión está verificada: un mapa importado idéntico al alerón de serie da la misma vuelta al milisegundo. Buen ejercicio de ampliación: buscar el ángulo que más tiempo gana, o probar un trasero de un solo elemento (pierde carga: ≈ 90,2 s y ≈ 304 km/h).',
  steps: [
    { type: 'info', text: '<p>El alerón se diseña en <b>AeroLab → pestaña Ala 3D</b>: ajusta la planta, el perfil, el ángulo y la altura, y en «Del túnel a la pista» pulsa <b>Enviar a VD-Sim</b> como alerón delantero. Al volver aquí, tu progreso en la práctica sigue guardado.</p><p>Si prefieres no salir, el botón del paso siguiente crea el «delantero tipo fórmula» con el mismo método de cálculo.</p>' },
    {
      type: 'task', text: 'Envía un <b>alerón delantero</b> desde AeroLab (o créalo aquí con el botón).',
      actions: [
        { label: 'Abrir AeroLab (Ala 3D)', run: api => { api.openAeroLab(); return ''; } },
        { label: 'Hazlo por mí: delantero tipo fórmula', run: api => { api.sendWing(buildWing(solveVLM, F2_FRONT, { role: 'front', cd0: 0.025, hEP: 0.15, name: 'Delantero tipo fórmula' })); return 'Alerón «Delantero tipo fórmula» creado con la red de vórtices.'; } },
      ],
      check: api => { const w = api.kitStore().front; return w ? { ok: true, msg: `Recibido «${w.name}»` } : { ok: false, msg: 'Todavía no hay ningún alerón delantero enviado desde AeroLab.' }; },
      record: (api, ctx) => {
        const w = api.kitStore().front, ref = api.builtin('front');
        ctx.k.wingId = w.created; ctx.k.wingName = w.name;
        rec(ctx, 'clW', `C_LA de tu alerón («${w.name}»)`, w.design.clA, 'm²', 3);
        rec(ctx, 'cdW', 'C_DA de tu alerón', w.design.cdA, 'm²', 3);
        rec(ctx, 'clS', 'C_LA del alerón de serie', ref.clA, 'm²', 3);
        rec(ctx, 'cdS', 'C_DA del alerón de serie', ref.cdA, 'm²', 3);
      },
    },
    { type: 'predict', key: 'lap', question: 'Con tu alerón montado en lugar del de serie (y todo lo demás igual), la vuelta será…', options: P_TUNEL, answer: tunelAns },
    {
      type: 'task', text: 'Primero, una vuelta de referencia con el <b>setup de serie</b> y el alerón de serie.',
      actions: [prep('Setup de serie y vuelta lanzada', null, true), QUICK],
      check: api => lapTask(api, s => M.sameSetup(s, api.defaults()), 'El setup actual no es el de serie (pulsa el primer botón; también quita los alerones importados).'),
      record: (api, ctx) => recTunel(api, ctx, 'R', findLap(api, s => M.sameSetup(s, api.defaults())), 'alerón de serie'),
    },
    {
      type: 'task', text: 'Ahora <b>monta tu alerón</b> (Setup → «Alerones de AeroLab» → «Montar en el coche», o el botón) y da otra vuelta válida.',
      actions: [{ label: 'Montar mi alerón', run: (api, ctx) => { api.mountWing('front'); api.auto(); api.resetFlying(); return 'Alerón montado; vuelta lanzada.'; } }, QUICK],
      check: (api, ctx) => lapTask(api, (s, plan) => kitLap(ctx)(s) && onlyDiffers(s, api.defaults(), ['aeroKit']), `Hace falta montar «${ctx.k.wingName}» como alerón delantero, con el resto del setup de serie.`),
      record: (api, ctx) => recTunel(api, ctx, 'K', findLap(api, s => kitLap(ctx)(s) && onlyDiffers(s, api.defaults(), ['aeroKit'])), 'alerón de AeroLab'),
    },
    { type: 'question', key: 'dt', kind: 'number', unit: 's', tolAbs: 0.03, text: '¿Cuántos segundos gana (−) o pierde (+) la vuelta con tu alerón? (tu alerón − serie)', answer: ctx => val(ctx, 'tK') - val(ctx, 'tR') },
    { type: 'question', key: 'dv', kind: 'number', unit: 'km/h', tolAbs: 1, text: '¿Cuántos km/h cambia la velocidad punta? (tu alerón − serie)', answer: ctx => val(ctx, 'vK') - val(ctx, 'vR'), explain: ctx => `Tu alerón tiene C<sub>D</sub>A ${f(val(ctx, 'cdW'), 3)} m² frente a ${f(val(ctx, 'cdS'), 3)} del de serie: ${val(ctx, 'cdW') < val(ctx, 'cdS') ? 'menos resistencia, más punta' : 'más resistencia, menos punta'}.` },
    { type: 'question', key: 'bal', kind: 'choice', options: P_BAL, answer: balAns, text: ctx => `El balance aerodinámico a 250 km/h ha pasado de ${f(val(ctx, 'balR'), 1)} % a ${f(val(ctx, 'balK'), 1)} % delante. ¿Qué notará el piloto en las curvas rápidas?`, explain: 'Si el morro se lleva más parte de la carga, el eje delantero gana agarre respecto al trasero: el coche gira más y la trasera queda más suelta. Si se lleva menos, el coche tiende a irse de morro.' },
    { type: 'question', key: 'lim', kind: 'choice', options: ['Porque la red de vórtices no tiene viscosidad (no ve la pérdida) y la resistencia de perfil y las placas son estimaciones', 'Porque VD-Sim no tiene aerodinámica', 'Porque el alerón no cambia nada'], answer: 0, text: '¿Por qué este resultado sirve para comparar alerones, pero no como cifra exacta de un coche real?' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'lap', P_TUNEL, tunelAns(ctx))}</p><p>Con «${ctx.k.wingName}» la vuelta cambia ${sg(val(ctx, 'tK') - val(ctx, 'tR'), 2)} s, la punta ${sg(val(ctx, 'vK') - val(ctx, 'vR'), 1)} km/h y el paso por la curva 3 ${sg(val(ctx, 'T3K') - val(ctx, 'T3R'), 1)} km/h. Así se trabaja en un equipo: el túnel (o el CFD) da el mapa aerodinámico y la simulación de vuelta dice si compensa.</p><p>Prueba a volver a AeroLab, cambiar el ángulo o la altura del alerón, enviarlo otra vez y repetir la vuelta.</p>`,
      actions: [{ label: 'Volver al alerón de serie', run: api => { api.unmountWing('front'); return 'Alerón de serie.'; } }],
    },
  ],
};

export const VD_LABS = [frenada, barras, aero, frenos, trazada, tunel];
