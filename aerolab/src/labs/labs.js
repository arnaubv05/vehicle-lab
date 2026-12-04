// Prácticas guiadas de AeroLab. Usan el motor compartido (shared/labs.js) y un adaptador `api` que main.js
// construye con el solver real (LBM en la GPU) y el método de red de vórtices (Ala 3D).
// Los valores esperados salen de lo que mide la simulación en cada práctica, nunca de una tabla.
import { rec, val } from '../../../shared/labs.js';
import { alpha0 } from '../geometry/naca.js';

const DEG = Math.PI / 180;
const f = (x, d = 2) => (Number.isFinite(x) ? x.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const predLine = (ctx, key, options, ans) => {
  const p = ctx.pred[key];
  if (p == null || !Number.isInteger(ans)) return '';
  return `Predijiste «${options[p]}» y la simulación dice «${options[ans]}» ${p === ans ? '✓' : '✗'}.`;
};
const argmax = a => a.reduce((b, v, i) => (v > a[b] ? i : b), 0);
const near = (a, b, t = 1e-6) => Math.abs(a - b) <= t;
const SUELO = { none: 'sin suelo', moving: 'suelo móvil', fixed: 'suelo fijo' };

/** Ajuste por mínimos cuadrados y = a·x + b. */
export function linfit(xs, ys) {
  const n = xs.length, mx = xs.reduce((s, v) => s + v, 0) / n, my = ys.reduce((s, v) => s + v, 0) / n;
  let sxy = 0, sxx = 0;
  for (let i = 0; i < n; i++) { sxy += (xs[i] - mx) * (ys[i] - my); sxx += (xs[i] - mx) ** 2; }
  const a = sxy / sxx;
  return { a, b: my - a * mx };
}

/** Tarea «espera a un barrido terminado de `key` con las condiciones del caso». */
function sweepTask(api, key, cond, need, minPts = 5) {
  if (api.view3d()) return { ok: false, msg: 'Vuelve a la vista «Perfil 2D»: el barrido usa el solver 2D.' };
  const sw = api.sweep();
  const good = sw && sw.key === key && sw.done ? sw.results.filter(r => Number.isFinite(r.cl)).length : 0;
  if (good >= minPts && cond(api)) return { ok: true, msg: `Barrido terminado: ${good} puntos válidos` };
  if (sw && sw.key === key && sw.done && cond(api)) return { ok: false, msg: `El barrido terminó con solo ${good} puntos válidos (de ${sw.results.length}): lánzalo otra vez.` };
  if (!cond(api)) return { ok: false, msg: need };
  if (sw && sw.key === key && sw.running) return { ok: false, msg: `Barrido en marcha: punto ${Math.max(1, sw.i + 1)} de ${sw.values.length}…` };
  if (sw && sw.key === key && !sw.running && !sw.done) return { ok: false, msg: 'El barrido se detuvo antes de acabar: lánzalo otra vez.' };
  return { ok: false, msg: 'Pulsa «Configurar y lanzar el barrido».' };
}
/** Tarea «espera a que el flujo se estabilice con estas condiciones». */
function settleTask(api, cond, need, extra = null, okMsg = null) {
  if (api.view3d()) return { ok: false, msg: 'Vuelve a la vista «Perfil 2D».' };
  if (!cond(api)) return { ok: false, msg: need };
  const st = api.stats();
  if (!st) return { ok: false, msg: 'Arrancando el solver…' };
  if (api.sweep() && api.sweep().running) return { ok: false, msg: 'Hay un barrido en marcha: espera a que termine o detenlo.' };
  if (!st.settled) return { ok: false, msg: `El flujo se está adaptando al cambio: ${Math.round(100 * st.progress)} %` };
  if (extra) { const e = extra(st); if (e) return { ok: false, msg: e }; }
  return { ok: true, msg: okMsg ? okMsg(st) : 'Flujo estabilizado' };
}
const launch = (key, from, to, n) => ({ label: 'Configurar y lanzar el barrido', run: api => { api.sweepCfg(key, from, to, n); api.startSweep(); return 'Barrido lanzado: los resultados aparecen en la gráfica «Barrido» de abajo.'; } });
const results = api => api.sweep().results.filter(r => Number.isFinite(r.cl)).map(r => ({ ...r }));     // sin puntos vacíos

// ------------------------------------------------------------------------------------------------ 1
const P_STALL = ['Hacia 5°', 'Entre 7° y 15°', 'A 16° o más (no llega a verse en el barrido)'];
const stallAns = ctx => { const a = ctx.k.aMax; return !Number.isFinite(a) ? NaN : a < 7 ? 0 : ctx.k.maxAtEnd ? 2 : 1; };
const isClean2412 = api => api.kind() === 'airfoil' && api.params().naca === '2412' && api.params().ground === 'none' && !api.params().inverted;

const perdida = {
  id: 'ae-perdida', title: 'Curva de sustentación y entrada en pérdida', level: 'Básico', minutes: 20,
  goal: 'Medir la curva C<sub>l</sub>(α) de un perfil NACA 2412, compararla con la teoría del perfil delgado y ver qué pasa en el flujo cuando el perfil entra en pérdida.',
  theory: 'Mientras el aire sigue la forma del perfil, la sustentación crece casi en línea recta con el ángulo de ataque: la teoría del perfil delgado da <span class="lab-formula">C<sub>l</sub> = 2π·(α − α<sub>0</sub>)</span>, con α en radianes y α<sub>0</sub> negativo si el perfil es curvado. A partir de cierto ángulo el aire ya no puede seguir el extradós, se despega y el perfil «entra en pérdida»: la sustentación deja de crecer y la resistencia se dispara.',
  teacher: 'El Re simulado es 6000 (el de un ala real es ~10⁶). En la prueba de desarrollo (resolución alta) salió: C<sub>l</sub> casi nulo entre −1,5° y 1° (α<sub>0</sub> ≈ 0° frente a −2,1° teórico), pendiente media ≈ 0,06 por grado hasta 6°, subida más rápida hasta un primer máximo C<sub>l</sub> ≈ 1,18 a 11°, caída a 13,5° y C<sub>d</sub> multiplicado por ≈ 8 entre 1° y 16°. Es el comportamiento típico de bajo Re (capa límite laminar que se separa y se vuelve a pegar). Buena ocasión para discutir por qué la teoría del perfil delgado supone Re alto y cuándo deja de valer; si la GPU lo permite, repetir con Re simulado mayor y LES para ver cómo se acerca a la teoría.',
  steps: [
    {
      type: 'task', text: 'Selecciona el caso <b>Perfil NACA 2412</b> en flujo libre (sin suelo, sin invertir). El botón lo hace por ti.',
      actions: [{ label: 'Preparar el caso', run: api => { api.setKind('airfoil'); api.setParams({ naca: '2412', inverted: false, ground: 'none', alpha: 4 }); return 'Perfil NACA 2412 en flujo libre, α = 4°.'; } }],
      check: api => (isClean2412(api) ? { ok: true, msg: 'NACA 2412 en flujo libre' } : { ok: false, msg: 'Hace falta el caso Perfil, NACA 2412, sin suelo y sin invertir.' }),
    },
    { type: 'predict', key: 'stall', question: '¿A qué ángulo de ataque crees que este perfil deja de ganar sustentación?', options: P_STALL, answer: stallAns },
    {
      type: 'task', text: 'Lanza un <b>barrido de α de −4° a 16°</b> (9 puntos). Tarda unos minutos según la tarjeta gráfica: mientras tanto, mira cómo cambia la estela al subir α.',
      actions: [launch('alpha', -4, 16, 9)],
      check: api => sweepTask(api, 'alpha', isClean2412, 'El caso ha cambiado: vuelve al NACA 2412 sin suelo (paso 1).', 7),
      record: (api, ctx) => {
        const R = results(api); ctx.k.res = R;
        const lin = R.filter(r => r.x <= 6.01), fit = linfit(lin.map(r => r.x), lin.map(r => r.cl));
        // primer máximo local de C_l (inicio de la pérdida); si no hay, el máximo está al final del barrido
        let iM = R.findIndex((r, k) => k < R.length - 1 && r.cl > 0 && R[k + 1].cl < r.cl);
        ctx.k.maxAtEnd = iM < 0;
        if (iM < 0) iM = argmax(R.map(r => r.cl));
        ctx.k.aMax = R[iM].x;
        const i0 = R.reduce((b, r, i) => (Math.abs(r.x) < Math.abs(R[b].x) ? i : b), 0);
        ctx.k.x0 = R[i0].x; ctx.k.cd0 = R[i0].cd; ctx.k.xEnd = R[R.length - 1].x; ctx.k.cdEnd = R[R.length - 1].cd;
        rec(ctx, 'slope', 'Pendiente medida (zona lineal, α ≤ 6°)', fit.a, '1/°', 4);
        rec(ctx, 'a0', 'Ángulo de sustentación nula medido', -fit.b / fit.a, '°', 2);
        rec(ctx, 'clMax', 'C_l en el primer máximo', R[iM].cl, '', 3);
        rec(ctx, 'aMax', 'Ángulo del primer máximo de C_l', R[iM].x, '°', 1);
        const j = R.findIndex((r, k) => k > 0 && R[k - 1].cl <= 0 && r.cl > 0);
        ctx.k.br = j > 0 ? [R[j - 1].x, R[j].x] : [R[0].x, R[1].x];
      },
    },
    {
      type: 'question', key: 'slope', kind: 'number', unit: 'por grado', tol: 0.03,
      text: 'La teoría del perfil delgado predice una pendiente de 2π por radián. ¿Cuánto es eso por grado?',
      answer: 2 * Math.PI * DEG,
      explain: ctx => `2π · π/180 ≈ 0,110 por grado. Tu barrido da ${f(val(ctx, 'slope'), 3)} por grado (${f(100 * val(ctx, 'slope') / (2 * Math.PI * DEG), 0)} % de la teoría). ${val(ctx, 'slope') < 0.8 * 2 * Math.PI * DEG ? 'A Re bajo la capa límite es gruesa y laminar, se despega con facilidad y «resta» curvatura efectiva al perfil: por eso la pendiente sale bastante menor que la teórica (pasa en drones y maquetas, no en un avión).' : 'Está cerca de la teoría: en la zona lineal el perfil se comporta como predice el modelo de perfil delgado.'}`,
    },
    {
      type: 'question', key: 'a0', kind: 'number', unit: '°', tolAbs: 0.75,
      text: ctx => `Mirando la gráfica «Barrido», ¿a qué ángulo α la sustentación es cero? (interpola entre los puntos de ${f(ctx.k.br[0], 1)}° y ${f(ctx.k.br[1], 1)}°)`,
      answer: ctx => val(ctx, 'a0'),
      explain: ctx => `Con la recta ajustada a los puntos lineales sale α<sub>0</sub> = ${f(val(ctx, 'a0'), 1)}°. La teoría da ${f(alpha0('2412') / DEG, 1)}° para el 2412: al ser un perfil curvado, debería sustentar incluso a α = 0. ${Math.abs(val(ctx, 'a0') - alpha0('2412') / DEG) > 1 ? 'Aquí la simulación se aparta de la teoría: a Re = 6000 la capa límite laminar se separa cerca del borde de salida y anula buena parte del efecto de la curvatura. Es un efecto real de los números de Reynolds bajos, no un error del cálculo.' : 'La simulación lo reproduce bien.'}`,
    },
    {
      type: 'task', text: 'Pon <b>α = 14°</b> y en la pestaña Vista elige el campo <b>«Componente uₓ (flujo inverso en azul)»</b>. Cuando se estabilice verás zonas azules sobre el extradós: aire que vuelve hacia delante.',
      actions: [{ label: 'Hazlo por mí', run: api => { api.setKind('airfoil'); api.setParams({ naca: '2412', inverted: false, ground: 'none', alpha: 14 }); api.setViz({ field: 1 }); return 'α = 14° y campo uₓ.'; } }],
      check: api => settleTask(api, a => isClean2412(a) && a.params().alpha >= 13 && a.viz().field === 1, 'Hace falta α ≥ 13° y el campo «Componente uₓ».'),
      record: (api, ctx) => { const st = api.stats(); rec(ctx, 'cl14', 'C_l a α = 14°', st.cl, '', 3); rec(ctx, 'cd14', 'C_d a α = 14°', st.cd, '', 3); },
    },
    { type: 'question', key: 'sep', kind: 'choice', options: ['Se despega de la superficie y forma una zona de recirculación', 'Se acelera todavía más', 'Se vuelve supersónico'], answer: 0, text: '¿Qué le pasa al flujo sobre el extradós cuando el perfil entra en pérdida?', explain: 'El aire que frena por la subida de presión hacia el borde de salida acaba parándose y dando la vuelta: la capa límite se separa. Detrás queda una estela ancha de baja presión.' },
    {
      type: 'question', key: 'cdr', kind: 'number', unit: 'veces', tol: 0.05,
      text: ctx => `En tu barrido, el C<sub>d</sub> a ${f(ctx.k.x0, 1)}° es ${f(ctx.k.cd0, 3)} y a ${f(ctx.k.xEnd, 1)}° es ${f(ctx.k.cdEnd, 3)}. ¿Cuántas veces mayor es la resistencia a ${f(ctx.k.xEnd, 0)}°?`,
      answer: ctx => ctx.k.cdEnd / ctx.k.cd0,
      explain: 'Con el flujo despegado la presión ya no se recupera detrás del perfil: aparece resistencia de presión, mucho mayor que la de fricción.',
    },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'stall', P_STALL, stallAns(ctx))} ${ctx.k.maxAtEnd ? `En el barrido el C<sub>l</sub> no llega a bajar: la pérdida, si la hay, está más allá de ${f(ctx.k.aMax, 0)}°.` : `El C<sub>l</sub> deja de crecer a ${f(ctx.k.aMax, 1)}° (C<sub>l</sub> = ${f(val(ctx, 'clMax'), 2)}) y baja en el punto siguiente: ahí empieza la pérdida.`}</p><p>Honestidad numérica: la simulación trabaja a Re = 6000, muy por debajo del de un ala real; la pendiente, el C<sub>l</sub> máximo y el ángulo de pérdida dependen de Re, así que las cifras no son las de un catálogo. Lo que sí reproduce es el mecanismo: zona lineal, separación del extradós y subida brusca de la resistencia.</p>`,
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 2
// El efecto suelo se mide con el método de red de vórtices (suelo = vórtices imagen): da un resultado estable y
// limpio. El CFD 2D a Re ≈ 6000 no sirve para medirlo con precisión (la carga oscila más que el efecto que se busca),
// así que aquí solo se usa para VER el campo de presión bajo el alerón.
const P_GE = ['Sube mucho (más de un 30 %)', 'Sube poco (menos de un 30 %)', 'Baja: el suelo estorba'];
const geAns = ctx => { const r = val(ctx, 'CLg') / val(ctx, 'CLf') - 1; return !Number.isFinite(r) ? NaN : r > 0.3 ? 0 : r > 0 ? 1 : 2; };
const FW = { planform: 'rect', span: 1.0, chord: 0.3, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true };
const isFW = api => { const p = api.vlm().p; return api.vlm().res && Object.entries(FW).every(([k, v]) => (typeof v === 'number' ? near(p[k], v) : p[k] === v)); };
const hc = api => api.vlm().p.height / api.vlm().p.chord;

const suelo = {
  id: 'ae-suelo', title: 'Efecto suelo en un alerón invertido', level: 'Medio', minutes: 15,
  goal: 'Medir cuánto aumenta la carga de un alerón delantero al acercarlo al suelo, entender por qué y ver en el CFD 2D dónde se genera la succión.',
  theory: 'Un alerón invertido empuja el aire hacia arriba y genera carga. Cerca del suelo, el aire que pasa por debajo queda encajonado y se acelera (efecto Venturi): la presión baja más y la carga sube. Además el suelo «tapa» parte de los torbellinos de punta, así que el ala pierde menos por los extremos. Muy cerca del suelo, en un ala real, las capas límite del alerón y del suelo acaban ahogando el hueco y la carga cae.',
  teacher: 'Valores del método de red de vórtices (alerón tipo: rectangular 1,0 × 0,3 m, 6412 invertido, α = 6°): |C<sub>L</sub>| 0,751 en aire libre; 0,817 a h/c = 1 (+9 %), 0,932 a 0,5 (+24 %), 1,194 a 0,25 (+59 %), 1,561 a 0,15 (+108 %). El factor e pasa de 0,97 a 2,2 a h/c = 0,25: a igual carga, mucha menos resistencia inducida. Es flujo potencial: no predice la caída de carga muy cerca del suelo (en ensayos a Re alto, máximo hacia h/c ≈ 0,1). El paso de CFD 2D es solo de observación: a Re ≈ 6000 la carga del perfil aislado oscila demasiado para medir el efecto con precisión, y conviene explicarlo así.',
  steps: [
    {
      type: 'task', text: 'En la pestaña <b>Ala 3D</b>, prepara el alerón delantero tipo (1,0 m × 0,3 m, perfil 6412 invertido, α = 6°) <b>sin suelo</b>: es la referencia en aire libre.',
      actions: [{ label: 'Preparar (aire libre)', run: api => { api.setVLM({ ...FW, groundOn: false }); return 'Alerón tipo en aire libre.'; } }],
      check: api => (isFW(api) && !api.vlm().p.groundOn ? { ok: true, msg: `Aire libre: |C_L| = ${f(Math.abs(api.vlm().res.CL), 3)}` } : { ok: false, msg: 'Hace falta el alerón tipo (rectangular 1,0 × 0,3 m, 6412 invertido, α = 6°) sin efecto suelo.' }),
      record: (api, ctx) => { const r = api.vlm().res; rec(ctx, 'CLf', 'Carga |C_L| en aire libre', Math.abs(r.CL), '', 3); rec(ctx, 'CDif', 'C_Di en aire libre', r.CDi, '', 4); rec(ctx, 'ef', 'Factor e en aire libre', r.e, '', 2); },
    },
    { type: 'predict', key: 'ge', question: 'Si lo acercas al suelo hasta h/c = 0,25 (7,5 cm bajo un alerón de 30 cm de cuerda), la carga…', options: P_GE, answer: geAns },
    {
      type: 'task', text: 'Activa el <b>efecto suelo</b> y pon la altura en <b>7,5 cm</b> (h/c = 0,25).',
      controls: [{ label: 'Altura sobre el suelo h', min: 0.03, max: 0.6, step: 0.005, unit: 'm', digits: 3, get: a => a.vlm().p.height, set: (a, v) => a.setVLM({ groundOn: true, height: v }) }],
      actions: [{ label: 'Hazlo por mí', run: api => { api.setVLM({ ...FW, groundOn: true, height: 0.075 }); return 'Efecto suelo a h = 7,5 cm.'; } }],
      check: api => { if (!isFW(api)) return { ok: false, msg: 'El alerón ha cambiado: vuelve a prepararlo (botón).' }; if (!api.vlm().p.groundOn) return { ok: false, msg: 'Activa el efecto suelo.' }; const h = hc(api); return Math.abs(h - 0.25) <= 0.02 ? { ok: true, msg: `h/c = ${f(h, 2)}: |C_L| = ${f(Math.abs(api.vlm().res.CL), 3)}` } : { ok: false, msg: `Ahora h/c = ${f(h, 2)} (hace falta 0,25).` }; },
      record: (api, ctx) => { const r = api.vlm().res; rec(ctx, 'CLg', 'Carga |C_L| a h/c = 0,25', Math.abs(r.CL), '', 3); rec(ctx, 'CDig', 'C_Di a h/c = 0,25', r.CDi, '', 4); rec(ctx, 'eg', 'Factor e a h/c = 0,25', r.e, '', 2); },
    },
    { type: 'question', key: 'pct', kind: 'number', unit: '%', tolAbs: 1.5, text: ctx => `La carga ha pasado de ${f(val(ctx, 'CLf'), 3)} a ${f(val(ctx, 'CLg'), 3)}. ¿Cuánto ha aumentado, en %?`, answer: ctx => 100 * (val(ctx, 'CLg') / val(ctx, 'CLf') - 1), explain: 'En la pestaña Ala 3D tienes la curva completa de C_L frente a h/c: cuanto más cerca, más crece.' },
    { type: 'question', key: 'eff', kind: 'choice', options: ['Que a igual carga el alerón cerca del suelo tiene mucha menos resistencia inducida: el suelo debilita los torbellinos de punta', 'Que el suelo frena el alerón', 'Que el método ha fallado'], answer: 0, text: ctx => `La C<sub>Di</sub> ha pasado de ${f(val(ctx, 'CDif'), 4)} a ${f(val(ctx, 'CDig'), 4)} (sube porque la carga sube mucho), pero el factor de eficiencia e ha pasado de ${f(val(ctx, 'ef'), 2)} a ${f(val(ctx, 'eg'), 2)}. ¿Qué significa?`, explain: 'Recuerda C<sub>Di</sub> = C<sub>L</sub>²/(π·AR·e): con e más del doble, la misma carga cuesta menos de la mitad de resistencia inducida.' },
    {
      type: 'task', text: 'Míralo ahora en el <b>CFD 2D</b>: caso Perfil, NACA 4412 invertido, suelo móvil, h/c = 0,25 y campo <b>«Presión (Cp)»</b>. Cuando se estabilice, fíjate en la mancha de succión (azul) encajonada entre el alerón y el suelo.',
      actions: [{ label: 'Hazlo por mí', run: api => { api.setKind('airfoil'); api.setParams({ naca: '4412', inverted: true, alpha: 6, ground: 'moving', hc: 0.25 }); api.setViz({ field: 3 }); return 'Perfil 4412 invertido a h/c = 0,25, campo de presión.'; } }],
      check: api => settleTask(api, a => a.kind() === 'airfoil' && a.params().inverted && a.params().ground === 'moving' && a.params().hc <= 0.35 && a.viz().field === 3, 'Hace falta el caso Perfil invertido, con suelo móvil, h/c ≤ 0,35 y el campo «Presión (Cp)».', null, () => 'Observa el hueco bajo el alerón'),
    },
    { type: 'question', key: 'tunnel', kind: 'choice', options: ['Porque con suelo fijo se forma una capa límite en el suelo que no existe en la pista y falsea el efecto suelo', 'Para que el coche no se mueva', 'Para enfriar los neumáticos'], answer: 0, text: '¿Por qué los túneles de viento de competición usan una cinta que se mueve bajo el coche?', explain: 'En pista el aire y el asfalto están quietos uno respecto al otro, y es el coche el que se mueve. En el túnel el coche está quieto y el aire se mueve: si el suelo también estuviera quieto, el aire rozaría con él y formaría una capa lenta justo donde trabaja el efecto suelo.' },
    { type: 'question', key: 'limit', kind: 'choice', options: ['La caída de carga cuando el hueco se «ahoga» por las capas límite (viscosidad)', 'El aumento de carga al acercarse al suelo', 'El efecto de los torbellinos de punta'], answer: 0, text: '¿Qué NO puede predecir el método de red de vórtices al acercar mucho el alerón al suelo?', explain: 'Es un método de flujo potencial (sin viscosidad): según él la carga crece sin límite al acercarse. En un alerón real hay una altura óptima, por debajo de la cual la carga cae.' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'ge', P_GE, geAns(ctx))}</p><p>A h/c = 0,25 el alerón da un ${f(100 * (val(ctx, 'CLg') / val(ctx, 'CLf') - 1), 0)} % más de carga que en aire libre, y con mucha mejor eficiencia. Esa sensibilidad a la altura es la razón de que los coches de efecto suelo sean tan exigentes con la suspensión: unos milímetros cambian mucho la carga y el balance.</p><p>Límites: el método de red de vórtices no tiene viscosidad, y el CFD 2D a Re ≈ 6000 oscila demasiado para medir con precisión el efecto sobre un perfil aislado; por eso aquí se usa solo para ver dónde aparece la succión.</p>`,
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 3
const P_ST = ['≈ 0,02', '≈ 0,2', '≈ 2'];
const stAns = ctx => { const s = val(ctx, 'St'); return !Number.isFinite(s) ? NaN : s < 0.06 ? 0 : s < 0.6 ? 1 : 2; };
const isCyl = (api, spin = 0) => api.kind() === 'cylinder' && Math.abs(api.flow().ReSim - 100) < 1 && near(api.params().spin, spin, 1e-9);

const karman = {
  id: 'ae-karman', title: 'Calle de vórtices de Kármán', level: 'Básico', minutes: 15,
  goal: 'Medir la frecuencia con la que un cilindro suelta torbellinos (número de Strouhal), comprobarla con <span class="lab-formula">f = St·U/D</span> y ver el efecto Magnus al hacerlo girar.',
  theory: 'Detrás de un cilindro, a partir de Re ≈ 50, los torbellinos se sueltan alternativamente de arriba y de abajo: es la calle de Kármán. Su frecuencia sigue <span class="lab-formula">f = St·U/D</span>, con un número de Strouhal St casi constante (≈ 0,2) en un rango enorme de Re. Por eso «cantan» los cables con viento y vibran las chimeneas.',
  teacher: 'A Re = 100 los experimentos (Williamson) dan St ≈ 0,164; en el túnel de la simulación el bloqueo de las paredes sube algo el valor (≈ 0,17–0,19). Con giro ωR/U = 1 aparece un C<sub>l</sub> medio claramente no nulo (efecto Magnus) y la calle se deforma; con giros ≳ 2 el desprendimiento llega a suprimirse.',
  steps: [
    {
      type: 'task', text: 'Selecciona el caso <b>Cilindro</b> con <b>Re simulado = 100</b> y sin giro.',
      actions: [{ label: 'Preparar el caso', run: api => { api.setKind('cylinder'); api.setFlow({ ReSim: 100 }); api.setParams({ spin: 0 }); return 'Cilindro a Re = 100, sin giro (campo: vorticidad).'; } }],
      check: api => (isCyl(api) ? { ok: true, msg: 'Cilindro a Re = 100' } : { ok: false, msg: 'Hace falta el caso Cilindro, Re simulado = 100 y giro 0.' }),
    },
    { type: 'predict', key: 'st', question: '¿Qué número de Strouhal (St = f·D/U) esperas?', options: P_ST, answer: stAns },
    {
      type: 'task', text: 'Espera a que el desprendimiento sea periódico (en la gráfica de coeficientes el C<sub>l</sub> oscila con amplitud constante). Puede tardar un minuto.',
      check: api => settleTask(api, isCyl, 'El caso ha cambiado: vuelve al cilindro a Re = 100 sin giro.', st => (st.periodic ? null : 'Esperando a que el desprendimiento se haga periódico…'), st => `Desprendimiento periódico: St = ${f(st.St, 3)}`),
      record: (api, ctx) => { const st = api.stats(); rec(ctx, 'St', 'Número de Strouhal medido', st.St, '', 3); rec(ctx, 'fHz', 'Frecuencia medida', api.hz(st.fLat), 'Hz', 1); ctx.k.U = api.flow().U; ctx.k.D = api.flow().L; },
    },
    {
      type: 'question', key: 'f', kind: 'number', unit: 'Hz', tol: 0.02,
      text: ctx => `Con St = ${f(val(ctx, 'St'), 3)}, U = ${f(ctx.k.U, 0)} m/s y D = ${f(ctx.k.D * 100, 0)} cm, ¿con qué frecuencia se suelta un torbellino de cada lado? (f = St·U/D)`,
      answer: ctx => val(ctx, 'St') * ctx.k.U / ctx.k.D,
      explain: ctx => `f = ${f(val(ctx, 'St'), 3)} · ${f(ctx.k.U, 0)} / ${f(ctx.k.D, 2)} ≈ ${f(val(ctx, 'St') * ctx.k.U / ctx.k.D, 1)} Hz. Es justo la frecuencia a la que oscila el C<sub>l</sub> en la simulación (${f(val(ctx, 'fHz'), 1)} Hz).`,
    },
    { type: 'question', key: 'f2', kind: 'number', unit: 'Hz', tol: 0.02, text: 'Si el viento soplara al doble de velocidad (y St no cambia), ¿qué frecuencia tendrías?', answer: ctx => 2 * val(ctx, 'St') * ctx.k.U / ctx.k.D, explain: 'La frecuencia es proporcional a la velocidad: por eso el «silbido» de un cable sube de tono cuando arrecia el viento.' },
    { type: 'question', key: 'ref', kind: 'choice', options: ['La simulación reproduce bien el experimento (diferencia menor del 15 %)', 'Hay una diferencia grande (más del 15 %)'], answer: ctx => (Math.abs(val(ctx, 'St') - 0.164) / 0.164 < 0.15 ? 0 : 1), text: ctx => `Los experimentos dan St ≈ 0,164 a Re = 100. Tu simulación da ${f(val(ctx, 'St'), 3)}. ¿Qué concluyes?`, explain: 'Las paredes del túnel simulado aceleran un poco el flujo alrededor del cilindro (bloqueo), lo que sube ligeramente St. Es un caso de validación clásico del método.' },
    {
      type: 'task', text: 'Haz <b>girar el cilindro</b>: giro ωR/U = 1. Espera a que se estabilice y mira la gráfica del C<sub>l</sub>.',
      controls: [{ label: 'Giro ωR/U', min: -2, max: 2, step: 0.05, digits: 2, get: a => a.params().spin, set: (a, v) => a.setParams({ spin: v }) }],
      actions: [{ label: 'Poner giro 1', run: api => { api.setKind('cylinder'); api.setFlow({ ReSim: 100 }); api.setParams({ spin: 1 }); return 'Giro ωR/U = 1.'; } }],
      check: api => settleTask(api, a => a.kind() === 'cylinder' && a.params().spin >= 0.95, api.kind() === 'cylinder' ? 'Hace falta un giro ωR/U de 1 o más.' : 'Vuelve al caso Cilindro (el botón «Poner giro 1» lo prepara).', null, st => `Estabilizado con giro: C_l medio ${f(st.cl, 2)}`),
      record: (api, ctx) => rec(ctx, 'clSpin', 'C_l medio con giro', api.stats().cl, '', 3),
    },
    { type: 'question', key: 'magnus', kind: 'choice', options: ['Aparece una fuerza lateral media: el efecto Magnus', 'No cambia nada'], answer: ctx => (Math.abs(val(ctx, 'clSpin')) > 0.1 ? 0 : 1), text: ctx => `Con giro, el C<sub>l</sub> medio vale ${f(val(ctx, 'clSpin'), 2)}. ¿Qué ha pasado?`, explain: 'Por un lado la superficie se mueve a favor del aire y por el otro en contra: la velocidad, y con ella la presión, es distinta a cada lado y aparece una fuerza neta. Es lo que curva un balón con efecto.' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'st', P_ST, stAns(ctx))}</p><p>St ≈ ${f(val(ctx, 'St'), 2)}: el cilindro suelta torbellinos a ${f(val(ctx, 'fHz'), 0)} Hz con ${f(ctx.k.U, 0)} m/s de viento. Si esa frecuencia coincide con una frecuencia propia de la estructura, entra en resonancia: es la causa de vibraciones en antenas, cables y chimeneas, y por eso se les ponen espirales (helicoidales) que rompen la calle de vórtices.</p>`,
      actions: [{ label: 'Quitar el giro', run: api => { api.setParams({ spin: 0 }); return 'Sin giro.'; } }],
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 4
// (Sustituye a una práctica sobre la rendija de un alerón multielemento: con la malla por defecto la rendija tiene
// menos de 3 celdas y el resultado era un artefacto numérico. Ver README, «Limitaciones».)
const P_CD = ['Baja', 'Sube', 'Prácticamente no cambia'];
const P_ONSET = ['Entre Re = 20 y Re = 40', 'Entre Re = 40 y Re = 100', 'No ha aparecido hasta Re = 100'];
const cdAns = ctx => { const r = val(ctx, 'cd100') / val(ctx, 'cd20') - 1; return !Number.isFinite(r) ? NaN : Math.abs(r) < 0.03 ? 2 : r < 0 ? 0 : 1; };
const onsetAns = ctx => (ctx.k.per40 ? 0 : ctx.k.per100 ? 1 : 2);
const isCylRe = (api, Re) => api.kind() === 'cylinder' && Math.abs(api.flow().ReSim - Re) < 0.5 && near(api.params().spin, 0, 1e-9);
const prepRe = Re => ({ label: `Preparar Re = ${Re}`, run: api => { api.setKind('cylinder'); api.setParams({ spin: 0 }); api.setFlow({ ReSim: Re }); api.resetFlow(); return `Cilindro a Re = ${Re}, flujo reiniciado.`; } });
const reTask = (Re, n) => ({
  type: 'task', text: `Pon el cilindro a <b>Re = ${Re}</b> (el botón reinicia el flujo) y espera a que se estabilice. Mira la estela con el campo de vorticidad.`,
  actions: [prepRe(Re)],
  check: api => settleTask(api, a => isCylRe(a, Re), `Hace falta el cilindro sin giro y Re simulado = ${Re} (usa el botón).`,
    st => (st.periodic || st.window > 50000 || Re < 60 ? null : 'Esperando a ver si aparece el desprendimiento alternado…'),
    st => `Re = ${Re}: C_d = ${f(st.cd, 3)} · estela ${st.periodic ? 'oscilante' : 'estacionaria'}`),
  record: (api, ctx) => { const st = api.stats(); rec(ctx, 'cd' + n, `C_d a Re = ${Re}`, st.cd, '', 3); ctx.k['per' + n] = !!st.periodic; if (st.periodic) rec(ctx, 'st' + n, `Strouhal a Re = ${Re}`, st.St, '', 3); },
});

const reynolds = {
  id: 'ae-reynolds', title: 'El número de Reynolds: de estela quieta a calle de vórtices', level: 'Avanzado', minutes: 20,
  goal: 'Medir cómo cambia la resistencia de un cilindro con el número de Reynolds, ver a partir de qué Re la estela deja de ser estacionaria y comparar con los ensayos clásicos.',
  theory: 'El número de Reynolds <span class="lab-formula">Re = U·D/ν</span> compara la inercia del aire con su viscosidad. A Re muy bajo manda la viscosidad: el aire rodea el cilindro casi pegado y la resistencia es grande en proporción. Al subir Re aparecen dos torbellinos fijos detrás; hacia Re ≈ 47 se vuelven inestables y empiezan a soltarse alternadamente (calle de Kármán). El coeficiente de resistencia C<sub>d</sub> baja a medida que crece Re.',
  teacher: 'Prueba de desarrollo (resolución alta): C<sub>d</sub> ≈ 2,37 a Re = 20, 1,77 a Re = 40 (ambas estelas estacionarias) y 1,49 a Re = 100 (oscilante, St ≈ 0,18). Los ensayos en flujo libre (Tritton, Williamson) dan ≈ 2,05 / 1,55 / 1,35: la simulación sale un 10–16 % por encima por el bloqueo de las paredes del túnel simulado. A Re = 100 la calle de vórtices tarda en formarse (decenas de diámetros recorridos); la tarea acepta el resultado aunque no llegue a detectarse si el flujo lleva mucho tiempo asentado. Ampliación: la «crisis de resistencia» hacia Re ≈ 3·10⁵ (C<sub>d</sub> cae a ≈ 0,3) y los hoyuelos de una pelota de golf.',
  steps: [
    { type: 'predict', key: 'cd', question: 'Al pasar de Re = 20 a Re = 100, el coeficiente de resistencia C_d del cilindro…', options: P_CD, answer: cdAns },
    reTask(20, 20),
    reTask(40, 40),
    { type: 'predict', key: 'shed', question: 'Hasta Re = 40 la estela debería ser estacionaria (dos torbellinos fijos detrás). ¿Seguirá así a Re = 100?', options: ['Sí, seguirá quieta', 'No: empezarán a soltarse torbellinos alternados'], answer: ctx => (ctx.k.per100 ? 1 : 0) },
    reTask(100, 100),
    { type: 'question', key: 'drop', kind: 'number', unit: '%', tolAbs: 1.5, text: ctx => `El C<sub>d</sub> ha pasado de ${f(val(ctx, 'cd20'), 3)} (Re = 20) a ${f(val(ctx, 'cd100'), 3)} (Re = 100). ¿Cuánto ha bajado, en %?`, answer: ctx => 100 * (1 - val(ctx, 'cd100') / val(ctx, 'cd20')), explain: 'Al crecer Re la viscosidad pesa menos frente a la inercia: la capa de aire frenado alrededor del cilindro es más fina y la resistencia, en proporción a ½ρU²D, es menor.' },
    { type: 'question', key: 'onset', kind: 'choice', options: P_ONSET, answer: onsetAns, text: '¿Entre qué valores de Re ha aparecido el desprendimiento alternado de torbellinos?', explain: 'La teoría de estabilidad y los ensayos sitúan el inicio hacia Re ≈ 47: por debajo, la estela es estacionaria; por encima, oscila.' },
    { type: 'question', key: 'err', kind: 'number', unit: '%', tolAbs: 1.5, text: ctx => `Los ensayos en flujo libre dan C<sub>d</sub> ≈ 2,05 a Re = 20. Tu simulación da ${f(val(ctx, 'cd20'), 3)}. ¿Cuál es el error relativo, en %? (positivo si la simulación da más)`, answer: ctx => 100 * (val(ctx, 'cd20') / 2.05 - 1), explain: 'En el túnel simulado el cilindro está entre dos paredes: el aire tiene menos sitio para rodearlo, se acelera más y la resistencia sube (efecto de bloqueo). En los túneles reales se corrige con fórmulas o haciendo la cámara mucho más ancha que el modelo.' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'cd', P_CD, cdAns(ctx))}<br>${predLine(ctx, 'shed', ['Sí, seguirá quieta', 'No: empezarán a soltarse torbellinos alternados'], ctx.k.per100 ? 1 : 0)}</p><p>C<sub>d</sub>: ${f(val(ctx, 'cd20'), 2)} (Re 20) → ${f(val(ctx, 'cd40'), 2)} (Re 40) → ${f(val(ctx, 'cd100'), 2)} (Re 100). Un coche circula a Re ≈ 10⁷: allí la capa límite es turbulenta y lo que domina es dónde se despega el flujo, no la viscosidad. Por eso los ensayos con maquetas a escala tienen que cuidar el número de Reynolds.</p>`,
    },
  ],
};

// ------------------------------------------------------------------------------------------------ 5
const P_AR = ['Mucho menor (menos de la mitad)', 'Algo menor', 'Igual o mayor'];
const arAns = ctx => { const r = val(ctx, 'CDi10') / val(ctx, 'CDi4'); return !Number.isFinite(r) ? NaN : r < 0.5 ? 0 : r < 0.95 ? 1 : 2; };
const wing = (span, alpha) => ({ planform: 'rect', span, chord: 0.3, sweep: 0, twist: 0, naca: '2412', alpha, inverted: false, groundOn: false });
const isRect = (api, AR) => { const v = api.vlm(); return v.res && v.p.planform === 'rect' && !v.p.groundOn && Math.abs(v.res.AR - AR) < 0.1 && near(v.p.sweep, 0) && near(v.p.twist, 0); };

const ala3d = {
  id: 'ae-ala3d', title: 'Ala finita: alargamiento y resistencia inducida', level: 'Medio', minutes: 15,
  goal: 'Con el método de red de vórtices (pestaña Ala 3D), medir la resistencia inducida de dos alas de distinto alargamiento y comprobar <span class="lab-formula">C<sub>Di</sub> = C<sub>L</sub>² / (π·AR·e)</span>.',
  theory: 'En un ala de longitud finita el aire se escapa por las puntas de la zona de alta presión a la de baja: se forman los torbellinos de punta, que inclinan el flujo hacia abajo y crean una resistencia «inducida» por la propia sustentación. Depende del alargamiento AR = b²/S (envergadura al cuadrado entre superficie): alas largas y estrechas pierden menos por las puntas.',
  teacher: 'Valores del método (rectangular, 2412, α = 6°, sin suelo): AR 4 → C<sub>L</sub> 0,527, C<sub>Di</sub> 0,0228, e 0,972; AR 10 → C<sub>L</sub> 0,695, C<sub>Di</sub> 0,0166, e 0,923. Al mismo α la C<sub>Di</sub> solo baja un 27 % porque el ala larga sustenta más; a igual C<sub>L</sub> baja ≈ 2,4 veces. Es un buen momento para insistir en comparar siempre a igualdad de sustentación.',
  steps: [
    {
      type: 'task', text: 'Prepara en la pestaña <b>Ala 3D</b> un ala rectangular de 1,2 m de envergadura y 0,3 m de cuerda (AR = 4), perfil 2412, α = 6°, sin suelo. El botón lo hace por ti.',
      actions: [{ label: 'Preparar el ala (AR = 4)', run: api => { api.setVLM(wing(1.2, 6)); return 'Ala rectangular, AR = 4, α = 6°.'; } }],
      check: api => (isRect(api, 4) ? { ok: true, msg: `AR = ${f(api.vlm().res.AR, 1)}` } : { ok: false, msg: 'Hace falta un ala rectangular de AR = 4, sin suelo, sin flecha ni torsión.' }),
      record: (api, ctx) => { const r = api.vlm().res; ctx.k.alpha = api.vlm().p.alpha; rec(ctx, 'CL4', 'C_L · AR 4', r.CL, '', 4); rec(ctx, 'CDi4', 'C_Di · AR 4', r.CDi, '', 5); rec(ctx, 'e4', 'Factor de eficiencia e · AR 4', r.e, '', 3); },
    },
    { type: 'question', key: 'cdi', kind: 'number', tol: 0.02, text: ctx => `Con C<sub>L</sub> = ${f(val(ctx, 'CL4'), 4)}, AR = 4 y e = ${f(val(ctx, 'e4'), 3)}, calcula C<sub>Di</sub> = C<sub>L</sub>²/(π·AR·e).`, answer: ctx => val(ctx, 'CL4') ** 2 / (Math.PI * 4 * val(ctx, 'e4')), explain: ctx => `C<sub>Di</sub> = ${f(val(ctx, 'CL4'), 3)}² / (π · 4 · ${f(val(ctx, 'e4'), 3)}) ≈ ${f(val(ctx, 'CL4') ** 2 / (Math.PI * 4 * val(ctx, 'e4')), 4)}, lo mismo que calcula el método de red de vórtices (${f(val(ctx, 'CDi4'), 4)}).` },
    { type: 'predict', key: 'ar', question: 'Con un ala de AR = 10 (2,5 veces más larga en proporción) al mismo ángulo, la resistencia inducida será…', options: P_AR, answer: arAns },
    {
      type: 'task', text: ctx => `Ahora el ala de <b>3 m de envergadura</b> (misma cuerda: AR = 10), con el mismo α = ${f(ctx.k.alpha, 1)}°.`,
      actions: [{ label: 'Preparar el ala (AR = 10)', run: (api, ctx) => { api.setVLM(wing(3.0, ctx.k.alpha)); return 'Ala rectangular, AR = 10.'; } }],
      check: (api, ctx) => (isRect(api, 10) && near(api.vlm().p.alpha, ctx.k.alpha) ? { ok: true, msg: `AR = ${f(api.vlm().res.AR, 1)}` } : { ok: false, msg: `Hace falta AR = 10 con α = ${f(ctx.k.alpha, 1)}°.` }),
      record: (api, ctx) => { const r = api.vlm().res; rec(ctx, 'CL10', 'C_L · AR 10 (mismo α)', r.CL, '', 4); rec(ctx, 'CDi10', 'C_Di · AR 10 (mismo α)', r.CDi, '', 5); rec(ctx, 'e10', 'Factor e · AR 10', r.e, '', 3); },
    },
    { type: 'question', key: 'why', kind: 'choice', options: ['Porque al mismo α el ala larga sustenta más, y la C_Di crece con C_L²', 'Porque el método está mal', 'Porque el factor e vale 1'], answer: 0, text: ctx => `La C<sub>Di</sub> solo ha bajado de ${f(val(ctx, 'CDi4'), 4)} a ${f(val(ctx, 'CDi10'), 4)}. ¿Por qué no es 2,5 veces menor?`, explain: ctx => `C<sub>L</sub> pasó de ${f(val(ctx, 'CL4'), 3)} a ${f(val(ctx, 'CL10'), 3)}: el ala larga pierde menos por las puntas y saca más sustentación del mismo ángulo. Para comparar bien hay que hacerlo con la misma C<sub>L</sub>.` },
    {
      type: 'task', text: ctx => `Ajusta el α del ala de AR = 10 hasta que C<sub>L</sub> ≈ ${f(val(ctx, 'CL4'), 3)} (±0,01), la misma sustentación que el ala corta.`,
      controls: [{ label: 'Ángulo de ataque α', min: -4, max: 12, step: 0.1, unit: '°', digits: 1, get: a => a.vlm().p.alpha, set: (a, v) => a.setVLM({ alpha: v }) }],
      actions: [{ label: 'Hazlo por mí', run: (api, ctx) => { const target = val(ctx, 'CL4'); let a1 = api.vlm().p.alpha, c1 = api.vlm().res.CL, a2 = a1 - 1; api.setVLM({ alpha: a2 }); let c2 = api.vlm().res.CL; for (let k = 0; k < 4 && Math.abs(c2 - target) > 0.002 && c2 !== c1; k++) { const a = a2 + (target - c2) * (a2 - a1) / (c2 - c1); a1 = a2; c1 = c2; a2 = Math.round(a * 100) / 100; api.setVLM({ alpha: a2 }); c2 = api.vlm().res.CL; } return `α = ${f(a2, 2)}° → C_L = ${f(c2, 3)}.`; } }],
      check: (api, ctx) => { const v = api.vlm(); if (!isRect(api, 10)) return { ok: false, msg: 'Hace falta el ala de AR = 10.' }; const d = v.res.CL - val(ctx, 'CL4'); return Math.abs(d) <= 0.01 ? { ok: true, msg: `C_L = ${f(v.res.CL, 3)} a α = ${f(v.p.alpha, 2)}°` } : { ok: false, msg: `Ahora C_L = ${f(v.res.CL, 3)}: ${d > 0 ? 'baja' : 'sube'} el ángulo.` }; },
      record: (api, ctx) => { const r = api.vlm().res; rec(ctx, 'CDi10s', 'C_Di · AR 10 (misma C_L)', r.CDi, '', 5); rec(ctx, 'a10s', 'α del ala AR 10 para la misma C_L', api.vlm().p.alpha, '°', 2); },
    },
    { type: 'question', key: 'ratio', kind: 'number', unit: 'veces', tol: 0.04, text: '¿Cuántas veces menor es ahora la C<sub>Di</sub> del ala de AR = 10, a igual sustentación?', answer: ctx => val(ctx, 'CDi4') / val(ctx, 'CDi10s'), explain: ctx => `La fórmula predice (AR<sub>10</sub>·e<sub>10</sub>)/(AR<sub>4</sub>·e<sub>4</sub>) = (10·${f(val(ctx, 'e10'), 3)})/(4·${f(val(ctx, 'e4'), 3)}) ≈ ${f(10 * val(ctx, 'e10') / (4 * val(ctx, 'e4')), 2)}.` },
    { type: 'question', key: 'glider', kind: 'choice', options: ['El planeador busca la mínima resistencia (AR alto); un alerón de coche busca mucha carga en poco espacio y el reglamento limita su anchura', 'Es una cuestión de estética', 'Porque el coche va más despacio'], answer: 0, text: '¿Por qué los planeadores tienen alas tan largas y estrechas y los alerones de un monoplaza no?' },
    {
      type: 'conclusion',
      text: ctx => `<p>${predLine(ctx, 'ar', P_AR, arAns(ctx))}</p><p>A igual sustentación, el ala de AR = 10 tiene ${f(val(ctx, 'CDi4') / val(ctx, 'CDi10s'), 1)} veces menos resistencia inducida. Por eso los alerones de competición, que son cortos (AR bajo), recurren a placas laterales (endplates): frenan el escape de aire por las puntas y se comportan como si fueran más largos.</p><p>Límite del método: es flujo potencial (sin viscosidad), no predice la pérdida ni la resistencia de fricción.</p>`,
    },
  ],
};

export const AERO_LABS = [perdida, suelo, karman, reynolds, ala3d];
