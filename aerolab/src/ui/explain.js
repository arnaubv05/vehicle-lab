// Motor de explicaciones del panel «¿Por qué?»: reglas de ingeniería alimentadas con los números del modelo.
import { alpha0, cmQuarterThin, parseNaca } from '../geometry/naca.js';
import { fmtRe } from '../lbm/units.js';

const DEG = Math.PI / 180;
const f = (v, d = 3) => (Number.isFinite(v) ? v.toFixed(d) : '—');
const pc = v => (Number.isFinite(v) ? `${(100 * v).toFixed(0)} %` : '—');
const sg = (v, d = 3) => (Number.isFinite(v) ? (v >= 0 ? '+' : '−') + Math.abs(v).toFixed(d) : '—');
const card = (title, body, cls = '') => `<section class="why-card ${cls}"><h4>${title}</h4>${body}</section>`;
const li = items => `<ul>${items.filter(Boolean).map(x => `<li>${x}</li>`).join('')}</ul>`;

export const PARAM_LABELS = {
  alpha: ['Ángulo de ataque α', '°'], naca: ['Perfil', ''], inverted: ['Invertido', ''], ground: ['Suelo', ''], hc: ['Altura al suelo h/c', ''],
  flapNaca: ['Perfil del flap', ''], flapChord: ['Cuerda del flap', 'c'], flapAngle: ['Ángulo del flap δ', '°'], gap: ['Gap', 'c'], overlap: ['Solape', 'c'],
  rideF: ['Altura delantera', 'mm'], rideR: ['Altura trasera', 'mm'], diffAngle: ['Ángulo del difusor', '°'], frontWing: ['Alerón delantero', ''], frontAngle: ['Ángulo alerón del.', '°'],
  rearWing: ['Alerón trasero', ''], rearAngle: ['Ángulo alerón tras.', '°'], spin: ['Giro ωR/U', ''], Lphys: ['Longitud de referencia', 'm'],
  plane: ['Plano del corte', ''], pos: ['Posición del corte', 'm'], ride: ['Altura sobre el suelo', 'mm'], axleF: ['Eje delantero', '%'], axleR: ['Eje trasero', '%'],
  units: ['Unidades', ''], nose: ['Morro', ''], up: ['Eje vertical', ''], ground_model: ['Suelo', ''],
};

/** Resultados compactos que se guardan en las instantáneas y se comparan. */
export function summarize(ctx) {
  const { st, surf, kind, car } = ctx;
  return {
    cl: st.cl, cd: st.cd, cm: st.cm, cl2: st.cl2, St: st.periodic ? st.St : NaN, clAmp: st.clAmp,
    ld: st.cl / st.cd, cdp: surf ? surf.cdp : NaN, cpMin: surf ? surf.cpMin : NaN,
    sep: surf && surf.seps.length ? Math.min(...surf.seps.filter(s => s.side === 1 || kind === 'cylinder').map(s => s.s)) : NaN,
    balance: car ? car.front : NaN, settled: st.settled,
  };
}

function regime(ctx) {
  const { lp, st } = ctx;
  const items = [
    `Re simulado <b>${fmtRe(lp.ReSim)}</b> frente al real <b>${fmtRe(lp.RePhys)}</b> (U∞ = ${lp.Uphys} m/s, L = ${lp.Lphys} m, aire a 20 °C).
     La malla no resuelve la capa límite a Re real, así que se simula el mismo flujo a un Re menor (semejanza dinámica parcial).
     Los coeficientes son representativos de <i>ese</i> Re: a Re real la capa límite es más fina, la fricción menor y la pérdida más tardía.`,
    `Mach de red ${f(lp.Ma, 2)} (el real sería ${f(lp.MaPhys, 2)}): el fluido de la red es casi incompresible (error ∝ Ma²).`,
    !st.settled ? `Aún en transitorio (${pc(st.progress)} del tiempo de asentamiento). Los valores medios se calculan después.` : null,
  ];
  return card('Régimen del flujo', li(items));
}

function airfoilCard(ctx) {
  const { params: p, st, surf, kind, caseInfo } = ctx;
  const out = [];
  const code = p.naca;
  const a0 = alpha0(code);
  const sgn = p.inverted ? -1 : 1;
  const thin = sgn * 2 * Math.PI * (p.alpha * DEG - a0);
  const ratio = st.cl / thin;
  const word = p.inverted ? 'carga aerodinámica (sustentación hacia el suelo)' : 'sustentación';
  out.push(`Con α = ${p.alpha}° el perfil ${code}${p.inverted ? ' invertido' : ''} genera <b>Cl = ${f(st.cl)}</b> de ${word}.
    La teoría de perfil delgado predice 2π(α − α0) = ${f(thin)} con α0 = ${f(a0 / DEG, 2)}° (la curvatura de la línea media
    desplaza la curva hacia ángulos negativos).`);
  if (Number.isFinite(ratio) && Math.abs(thin) > 0.05) {
    if (ratio < 0.55) out.push(`El modelo da solo el ${pc(ratio)} de la teoría: o el perfil está en <b>pérdida</b> (separación masiva, ver abajo) o el Re es muy bajo
      y la capa límite, gruesa, «descurva» el perfil y no deja que la circulación se ajuste a la condición de Kutta.`);
    else if (ratio < 0.9) out.push(`El ${pc(ratio)} de la teoría es lo esperable a este Re: la capa límite (más gruesa en el extradós) reduce la curvatura efectiva y
      la circulación. A Re real (≈${fmtRe(ctx.lp.RePhys)}) el valor se acercaría más a la teoría hasta la pérdida.`);
    else out.push(`El ${pc(ratio)} de la teoría: la circulación casi alcanza el valor no viscoso${ctx.params.ground && ctx.params.ground !== 'none' ? ', reforzada por el suelo' : ''}.`);
  }
  const cmt = sgn * cmQuarterThin(code);
  out.push(`Momento en c/4: Cm = ${f(st.cm)} (perfil delgado: ${f(cmt)}). ${Math.abs(cmt) > 0.01 ? 'La curvatura genera un momento de picado constante: es la razón de que un perfil curvado necesite cola o alerón compensador.' : 'Perfil simétrico: el centro de presiones está cerca de c/4 y el momento es casi nulo.'}`);
  if (surf) {
    const at = surf.cpMinAt;
    out.push(`Pico de succión Cp<sub>min</sub> = ${f(surf.cpMin, 2)} en x/c ≈ ${f(at ? at.s : NaN, 2)}. Desde ahí hasta el borde de salida la presión
      se recupera: es un <b>gradiente adverso</b> que frena la capa límite. Cuanto más intenso es el pico, más le cuesta a la capa límite llegar al final sin separarse.`);
    const suction = surf.seps.filter(s => s.side === 1);
    if (suction.length) {
      const s = suction[0];
      if (s.reatt !== null && s.reatt - s.s < 0.5) out.push(`Burbuja de separación laminar en x/c ≈ ${f(s.s, 2)}–${f(s.reatt, 2)}: la capa límite se separa, transiciona en la capa de cortadura y se vuelve a pegar. Es típica de Re bajos.`);
      else if (s.s > 0.75) out.push(`Separación cerca del borde de salida (x/c ≈ ${f(s.s, 2)}): primer síntoma de la pérdida. Si subes α, el punto de separación avanzará hacia el borde de ataque y Cl dejará de crecer.`);
      else out.push(`<b>Separación en x/c ≈ ${f(s.s, 2)}</b>: buena parte de la cara de succión está en flujo inverso. Es una pérdida (stall): la sustentación cae y la resistencia de presión se dispara.`);
    } else if (st.settled) out.push('La capa límite llega pegada al borde de salida en la cara de succión (no hay flujo inverso junto a la pared).');
    out.push(`Resistencia: Cd = ${f(st.cd, 4)}, de la que ~${pc(surf.cdp / st.cd)} es de presión (forma/estela) y el resto fricción. ${surf.cdp / st.cd < 0.5 ? 'Con el flujo pegado domina la fricción, que a este Re bajo es mucho mayor que a Re real.' : 'Domina la resistencia de presión: la estela es ancha, señal de separación.'}`);
  }
  if (Number.isFinite(st.cl / st.cd)) out.push(`Eficiencia L/D = ${f(Math.abs(st.cl / st.cd), 1)}.`);
  if (kind === 'multi') {
    const share = st.cl2 / st.cl;
    out.push(`El flap aporta el ${pc(share)} de la carga total. ${caseInfo && caseInfo.gapCells < 2.5 ? `<b>Ojo</b>: el gap mide solo ${f(caseInfo.gapCells, 1)} celdas; con tan poca resolución el chorro del gap está mal resuelto (sube la resolución).` : ''}`);
    out.push(`Cómo funciona un multielemento (Smith, 1975): el flap acelera el flujo en el borde de salida del principal (<i>efecto de descarga</i>, menos gradiente adverso), el principal induce
      circulación extra en el flap (<i>efecto de circulación</i>), y el gap alimenta al flap con una capa límite nueva y energética. Por eso se puede curvar mucho más el conjunto sin que se separe.
      Con el gap demasiado pequeño el chorro no tiene caudal; demasiado grande, los elementos dejan de interactuar.`);
    const flapSep = surf && surf.seps.find(s => s.elem === 1 && s.side === 1);
    if (flapSep) out.push(`El flap está separado desde x/c ≈ ${f(flapSep.s, 2)}: ángulo excesivo para este gap/Re. Bajar el ángulo o ajustar el gap suele recuperar carga.`);
  }
  if (p.ground && p.ground !== 'none') {
    out.push(`<b>Efecto suelo</b> (h/c = ${p.hc}): ${p.inverted
      ? 'la cara de succión mira al suelo; el canal entre ala y suelo se estrecha, el aire se acelera (efecto Venturi) y la succión crece. La carga aumenta al bajar h hasta que la capa límite del ala y la del suelo interactúan y el flujo se separa: por debajo de h/c ≈ 0.1 la carga cae (Zerihan & Zhang).'
      : 'la cara de presión mira al suelo y el aire se «remansa» bajo el ala (efecto colchón): sube la sobrepresión inferior y baja la resistencia inducida en 3D.'}
      ${p.ground === 'fixed' ? ' Con suelo fijo se forma su propia capa límite, que no existe en la realidad (el coche se mueve respecto al suelo): por eso los túneles usan cinta móvil.' : ' El suelo se mueve a U∞, como en un túnel con cinta rodante.'}`);
  }
  if (st.periodic) out.push(`Estela periódica: Cl oscila ±${f(st.clAmp, 3)} con St = ${f(st.St, 3)} (basado en la cuerda). Basado en la altura frontal (≈ c·sinα + t) estaría en torno a 0.2, típico de desprendimiento de vórtices.`);
  return card(kind === 'multi' ? 'Alerón multielemento' : 'Perfil', li(out));
}

function cylinderCard(ctx) {
  const { lp, st, params: p, surf } = ctx;
  const Re = lp.ReSim;
  const out = [];
  let reg;
  if (Re < 47) reg = 'Re < 47: flujo estacionario con dos vórtices simétricos pegados tras el cilindro (sin oscilación).';
  else if (Re < 190) reg = '47 < Re < 190: <b>calle de vórtices de Kármán</b> laminar y bidimensional; los vórtices se desprenden alternativamente.';
  else if (Re < 1000) reg = '190 < Re < 1000: en la realidad la estela se vuelve tridimensional; un modelo 2D sobrestima la coherencia de los vórtices.';
  else reg = 'Re > 1000: estela turbulenta; en 2D la LES da tendencias, no valores fiables (la crisis de resistencia a Re ≈ 3·10⁵ no se puede capturar aquí).';
  out.push(reg);
  if (st.periodic) {
    const ref = Re > 47 && Re < 180 ? 0.2175 - 5.1064 / Re : NaN;
    out.push(`St = f·D/U = <b>${f(st.St, 3)}</b>${Number.isFinite(ref) ? ` (experimental, Fey et al.: ${f(ref, 3)})` : ''}. A U∞ = ${lp.Uphys} m/s y D = ${lp.Lphys} m eso son <b>${f(st.St * lp.Uphys / lp.Lphys, 1)} Hz</b>:
      la fuerza lateral alterna a esa frecuencia (por eso vibran los cables y las antenas: si coincide con una frecuencia propia, hay resonancia).`);
    out.push(`Cl oscila ±${f(st.clAmp, 3)}; Cd medio ${f(st.cd)}${Re > 80 && Re < 120 ? ' (referencia a Re = 100: ≈ 1.33–1.35 sin confinar; el bloqueo del dominio lo sube algo)' : ''}. La resistencia oscila al doble de frecuencia que la sustentación.`);
  } else if (st.settled) out.push(`Sin oscilación periódica apreciable: Cd = ${f(st.cd)}.`);
  if (surf) out.push(`El Cp vale 1 en el punto de remanso delantero (θ = 0°), cae hasta ${f(surf.cpMin, 2)} hacia θ ≈ ${f(surf.cpMinAt ? surf.cpMinAt.s : NaN, 0)}° y no se recupera detrás: la diferencia delante-detrás es la resistencia de presión (~${pc(surf.cdp / st.cd)} del total).`);
  if (p.spin) {
    out.push(`<b>Efecto Magnus</b> (ωR/U = ${p.spin}): la pared arrastra el fluido; por un lado se acelera y por el otro se frena, lo que crea circulación y sustentación Cl = ${f(st.cl)}.
      El flujo potencial daría Cl = 2π·ωR/U = ${f(2 * Math.PI * p.spin, 2)}; el real es menor por la viscosidad. ${p.spin >= 2 ? 'A partir de ωR/U ≈ 2 el desprendimiento de vórtices se suprime.' : ''}`);
  }
  return card('Cilindro', li(out));
}

function carCard(ctx) {
  const { st, lp, params: p, surf, car } = ctx;
  const out = [];
  const q = lp.q, L = lp.Lphys;
  const down = -st.cl * q * L;
  out.push(`Carga aerodinámica <b>${f(down, 0)} N por metro de anchura</b> (Cl = ${f(st.cl)} sobre la longitud, negativo = hacia el suelo) y resistencia ${f(st.cd * q * L, 0)} N/m (Cd = ${f(st.cd, 4)}).
    Eficiencia −L/D = ${f(-st.cl / st.cd, 2)}.`);
  if (car && Number.isFinite(car.front) && -st.cl > 0.05) out.push(`Reparto de la carga: <b>${pc(car.front)} delante</b> / ${pc(1 - car.front)} detrás (momento respecto al eje delantero, batalla 3.1 m).
    ${car.front < 0.35 ? 'Muy trasero: el coche tendrá subviraje en curva rápida.' : car.front > 0.5 ? 'Muy delantero: tenderá a sobrevirar en curva rápida.' : 'En la ventana habitual (~40–45 % delante).'}`);
  else if (car) out.push('Ahora mismo casi no hay carga neta: la succión del túnel apenas compensa la de la cara superior, así que el reparto no tiene sentido. Prueba a bajar el coche, suavizar el difusor o subir los alerones.');
  const throat = ctx.caseInfo && ctx.caseInfo.throatMm;
  out.push(`El corte pasa por el túnel Venturi del fondo: la entrada se estrecha hasta una <b>garganta de ${f(throat, 0)} mm</b> sobre el asfalto, donde el aire se acelera y la presión cae (Bernoulli);
    después el difusor (${p.diffAngle}°) lo decelera de forma controlada hasta la presión de la estela, y eso «tira» del caudal que entra bajo el coche.
    Fondo a ${p.rideF} mm delante y ${p.rideR} mm detrás (rake ${f(Math.atan((p.rideR - p.rideF) / 1000 / 2.95) / DEG, 2)}°).`);
  out.push('Al bajar el coche la garganta se cierra y la carga sube… hasta que las capas límite del fondo y del suelo ocupan buena parte del hueco o el difusor se separa: entonces la carga cae de golpe. Esa pérdida brusca y su recuperación al subir es el mecanismo del <i>porpoising</i>.');
  if (surf) {
    const lower = Object.values(surf.sides).filter(s => s.side === -1 && s.elem === 0).flatMap(s => s.pts);
    const floor = lower.filter(q2 => q2.s > 0.32 && q2.s < 0.66);
    const diff = lower.filter(q2 => q2.s >= 0.67 && q2.s <= 0.88);
    if (floor.length) {
      const m = floor.reduce((a, b) => a + b.cp, 0) / floor.length;
      out.push(`Cp medio bajo el suelo: ${f(m, 2)}. ${m < -0.5 ? 'Succión fuerte: el suelo trabaja.' : 'Succión débil: el suelo trabaja poco (demasiada altura o difusor separado).'}`);
    }
    if (diff.length) {
      const rev = diff.filter(q2 => q2.ut < 0).length / diff.length;
      if (rev > 0.25) out.push(`<b>El difusor está separado</b> (${pc(rev)} de su superficie con flujo inverso): la expansión es demasiado brusca para la capa límite. Al separarse deja de recuperar presión y la carga del suelo cae. Prueba un ángulo menor.`);
      else out.push('El flujo sigue pegado en el difusor: la expansión es asumible para la capa límite.');
    }
  }
  if (p.ground === 'fixed') out.push('Suelo fijo: la capa límite del suelo «come» parte del canal bajo el coche y se pierde carga. En pista el suelo se mueve respecto al coche (suelo móvil).');
  out.push('Limitación 2D: el túnel se trata como infinitamente ancho. No hay ruedas, ni fugas laterales bajo el fondo, ni los vórtices de los bordes del suelo que en 3D sellan el túnel; los valores absolutos no son los de un coche real, las tendencias sí.');
  return card('Monoplaza', li(out));
}

function drawCard(ctx) {
  const { st } = ctx;
  const out = [`Cd = ${f(st.cd)} y Cl = ${f(st.cl)} referidos a la altura frontal de lo dibujado (${ctx.caseInfo.h || '—'} celdas).`,
    st.cd > 1 ? 'Cuerpo romo: la resistencia es casi toda de presión por la estela ancha tras la separación.' : 'Cuerpo relativamente fuselado: la estela es estrecha.',
    st.periodic ? `Desprende vórtices con St = ${f(st.St, 3)}.` : null,
    'Prueba a redondear los bordes de ataque y alargar la cola para ver cómo baja Cd: la clave es retrasar la separación.'];
  return card('Dibujo libre', li(out));
}

function changeText(key, a, b, kind) {
  const d = typeof a === 'number' && typeof b === 'number' ? b - a : null;
  const up = d !== null && d > 0;
  switch (key) {
    case 'alpha': return up ? 'Más α → más circulación y carga, pero pico de succión más intenso y gradiente adverso más fuerte: la separación se adelanta.' : 'Menos α → menos carga y menos resistencia; capa límite más holgada.';
    case 'hc': return up ? 'Más altura → el ala se aleja del suelo y pierde el refuerzo del efecto suelo.' : 'Menos altura → más efecto suelo (Venturi) mientras la capa límite no se separe.';
    case 'flapAngle': return up ? 'Más ángulo de flap → más curvatura del conjunto y más carga, con más riesgo de separación en el flap.' : 'Menos ángulo de flap → menos carga y resistencia.';
    case 'gap': return up ? 'Más gap → más caudal por la ranura, pero menos interacción entre elementos.' : 'Menos gap → más interacción, pero el chorro puede quedarse sin caudal (y necesita resolución).';
    case 'rideF': case 'rideR': return up ? 'Más altura → canal más abierto bajo el coche: menos aceleración del flujo y menos succión.' : 'Menos altura → más succión bajo el suelo hasta que la capa límite lo impide.';
    case 'diffAngle': return up ? 'Más ángulo de difusor → más expansión y más succión aguas arriba… si la capa límite no se separa.' : 'Menos ángulo → expansión más suave, más robusta, menos carga potencial.';
    case 'rearAngle': return up ? 'Más alerón trasero → más carga detrás (el reparto se va hacia atrás) y más resistencia.' : 'Menos alerón trasero → reparto hacia delante y menos resistencia.';
    case 'frontAngle': return up ? 'Más alerón delantero → el reparto se va hacia delante.' : 'Menos alerón delantero → reparto hacia atrás.';
    case 'spin': return up ? 'Más giro → más circulación (Magnus) y más fuerza lateral.' : 'Menos giro → menos fuerza lateral.';
    case 'naca': return 'Cambio de perfil: espesor y curvatura cambian α0, el pico de succión y la resistencia.';
    case 'inverted': return 'Invertir el perfil cambia el signo de la fuerza: de sustentación a carga.';
    case 'ground': return 'Cambio de condición de suelo.';
    default: return '';
  }
}

function compareCard(ctx, ref) {
  if (!ref) return '';
  const cur = summarize(ctx);
  const rows = [];
  if (ref.kind !== ctx.kind) return card(`Comparación con «${ref.name}»`, '<p>La referencia es de otro caso; elige una del mismo tipo para comparar.</p>');
  const changes = [];
  for (const k of Object.keys({ ...ref.params, ...ctx.params })) {
    if (k === 'Lphys') continue;
    if (JSON.stringify(ref.params[k]) !== JSON.stringify(ctx.params[k])) {
      const [lab, unit] = PARAM_LABELS[k] || [k, ''];
      changes.push(`<b>${lab}</b>: ${ref.params[k]} → ${ctx.params[k]} ${unit} — ${changeText(k, ref.params[k], ctx.params[k], ctx.kind)}`);
    }
  }
  if (ref.flow.ReSim !== ctx.lp.ReSim) changes.push(`<b>Re simulado</b>: ${fmtRe(ref.flow.ReSim)} → ${fmtRe(ctx.lp.ReSim)} — ${ctx.lp.ReSim > ref.flow.ReSim ? 'más Re → capa límite más fina, menos fricción, separación más tardía.' : 'menos Re → más viscosidad relativa.'}`);
  const R = ref.results;
  const line = (lab, a, b, d = 3) => `<tr><td>${lab}</td><td>${f(a, d)}</td><td>${f(b, d)}</td><td class="${b - a >= 0 ? 'pos' : 'neg'}">${sg(b - a, d)}</td></tr>`;
  rows.push(line('Cl', R.cl, cur.cl), line('Cd', R.cd, cur.cd, 4), line('Cm', R.cm, cur.cm));
  if (ctx.kind === 'multi' || ctx.kind === 'car') rows.push(line(ctx.kind === 'car' ? 'Cl alerón tras.' : 'Cl flap', R.cl2, cur.cl2));
  if (Number.isFinite(R.balance) || Number.isFinite(cur.balance)) rows.push(line('Reparto delantero', R.balance, cur.balance, 3));
  if (Number.isFinite(R.St) || Number.isFinite(cur.St)) rows.push(line('St', R.St, cur.St));
  rows.push(line('L/D', R.ld, cur.ld, 2));
  const verdict = [];
  const dCl = cur.cl - R.cl, dCd = cur.cd - R.cd;
  if (Number.isFinite(dCl) && Number.isFinite(dCd)) {
    const loadSign = ctx.kind === 'car' || ctx.params.inverted ? -1 : 1;
    const gain = loadSign * dCl;
    verdict.push(`${gain > 0 ? 'Gana' : 'Pierde'} ${f(Math.abs(dCl), 3)} de ${loadSign < 0 ? 'carga' : 'sustentación'} y ${dCd > 0 ? 'añade' : 'reduce'} ${f(Math.abs(dCd), 4)} de resistencia
      ${Math.abs(dCd) > 1e-5 ? `(${f(Math.abs(dCl / dCd), 1)} unidades de ${loadSign < 0 ? 'carga' : 'Cl'} por unidad de Cd)` : ''}.`);
  }
  if (Number.isFinite(cur.sep) !== Number.isFinite(R.sep)) verdict.push(Number.isFinite(cur.sep) ? `Ahora aparece separación en x ≈ ${f(cur.sep, 2)}.` : 'La separación que había en la referencia ha desaparecido.');
  else if (Number.isFinite(cur.sep)) verdict.push(`La separación pasa de ${f(R.sep, 2)} a ${f(cur.sep, 2)}.`);
  return card(`Comparación con «${ref.name}»`, `${changes.length ? li(changes) : '<p>Mismos parámetros geométricos.</p>'}
    <table class="cmp"><thead><tr><th></th><th>Ref.</th><th>Actual</th><th>Δ</th></tr></thead><tbody>${rows.join('')}</tbody></table>${li(verdict)}
    ${!cur.settled || !R.settled ? '<p class="muted">Alguno de los dos casos no estaba asentado: compara cuando ambos muestren medias.</p>' : ''}`);
}

export function explain(ctx, ref = null) {
  const parts = [regime(ctx)];
  if (ctx.kind === 'airfoil' || ctx.kind === 'multi') parts.push(airfoilCard(ctx));
  else if (ctx.kind === 'cylinder') parts.push(cylinderCard(ctx));
  else if (ctx.kind === 'car') parts.push(carCard(ctx));
  else parts.push(drawCard(ctx));
  parts.push(compareCard(ctx, ref));
  return parts.join('');
}

export { parseNaca };
