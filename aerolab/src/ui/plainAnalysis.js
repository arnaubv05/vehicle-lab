// Análisis en palabras sencillas: interpreta lo que está pasando en la simulación y, tras cada ajuste,
// explica qué ha cambiado, por qué y si merece la pena. Usa solo los números del modelo (coeficientes
// medios, oscilación, separación, presión mínima, reparto); nada de texto fijo que no dependa del resultado.

const nf = (v, d = 1) => (Number.isFinite(v) ? v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }) : '—');
const pct = (v, d = 0) => (Number.isFinite(v) ? `${v >= 0 ? '+' : '−'}${nf(Math.abs(v), d)} %` : '—');

/** Qué tipo de fuerza vertical busca cada caso: carga (hacia abajo) o sustentación (hacia arriba). */
function forceSense(st) {
  const p = st.params, k = st.kind;
  if (k === 'car' || p.inverted) return 'load';
  if (k === 'model' || k === 'model3d') return st.res.cl < 0 ? 'load' : 'lift';
  if (k === 'cylinder' || k === 'draw') return 'side';
  return 'lift';
}

const LABELS = {
  alpha: ['el ángulo de ataque', '°'], naca: ['el perfil', ''], inverted: ['la orientación (invertido)', ''], ground: ['el tipo de suelo', ''], hc: ['la altura al suelo', ' cuerdas'],
  flapNaca: ['el perfil del flap', ''], flapChord: ['el tamaño del flap', ' c'], flapAngle: ['el ángulo del flap', '°'], gap: ['la rendija (gap)', ' c'], overlap: ['el solape', ' c'],
  rideF: ['la altura del fondo delante', ' mm'], rideR: ['la altura del fondo detrás', ' mm'], diffAngle: ['el ángulo del difusor', '°'], frontWing: ['el alerón delantero', ''], frontAngle: ['el ángulo del alerón delantero', '°'],
  rearWing: ['el alerón trasero', ''], rearAngle: ['el ángulo del alerón trasero', '°'], spin: ['el giro del cilindro', ''],
  plane: ['el plano de corte', ''], pos: ['la posición del corte', ' m'], axleF: ['la posición del eje delantero', ' %'], axleR: ['la posición del eje trasero', ' %'], ride: ['la altura del modelo sobre el suelo', ' mm'],
  units: ['las unidades del archivo', ''], nose: ['la orientación del morro', ''], up: ['el eje vertical', ''], model: ['el modelo', ''],
  U: ['la velocidad del aire', ' m/s'], L: ['la longitud de referencia', ' m'], ReSim: ['el Re simulado', ''], res: ['la resolución de la malla', ''], Ulat: ['la velocidad de red', ''], les: ['el modelo de turbulencia', ''], cs: ['la constante de turbulencia', ''],
  grid3: ['la malla 3D', ''], sym: ['la media maqueta', ''], shape: ['el dibujo', ''],
};
const showVal = v => (typeof v === 'boolean' ? (v ? 'sí' : 'no') : typeof v === 'number' ? nf(v, Math.abs(v) < 1 ? 3 : Math.abs(v) < 20 ? 1 : 0) : String(v));

/** Causa física de cada parámetro, en palabras sencillas (dir: +1 sube, −1 baja, 0 cambio no numérico). */
function cause(key, dir, sense) {
  const up = dir > 0;
  const C = {
    alpha: up ? 'Al inclinar más el perfil desvía más aire y la fuerza sube, hasta el ángulo de pérdida: ahí el aire ya no puede seguir la cara de succión y se despega.' : 'Con menos inclinación desvía menos aire, así que la fuerza baja; a cambio, el aire va más pegado y suele haber menos resistencia.',
    naca: 'Has cambiado la forma del perfil: más curvatura (primer dígito) da más fuerza; más grosor cambia dónde y cuándo se despega el aire.',
    inverted: 'Al darle la vuelta, la fuerza cambia de sentido: lo que antes levantaba ahora empuja hacia el suelo (o al revés).',
    ground: 'El suelo cambia el aire de debajo. Un suelo móvil se parece a la pista; uno fijo deja una capa de aire lento pegada al suelo que resta efecto suelo.',
    hc: up ? 'Al alejarlo del suelo el efecto suelo se debilita: el aire de debajo ya no se acelera tanto.' : 'Al acercarlo al suelo, el aire de debajo se acelera y su presión baja (efecto suelo). Si se acerca demasiado, el aire se frena en el hueco y la fuerza cae.',
    flapAngle: up ? 'Más ángulo de flap curva más el conjunto y da más carga, hasta que el aire no puede seguir el flap y se despega.' : 'Menos ángulo de flap: menos carga, pero menos resistencia y el aire va más pegado.',
    flapChord: up ? 'Un flap más grande añade superficie y curvatura: más fuerza y más resistencia.' : 'Un flap más pequeño da menos fuerza y menos resistencia.',
    gap: 'La rendija controla el chorro de aire rápido que mantiene pegado el aire en el flap: hay un tamaño óptimo y alejarse de él (por arriba o por abajo) funciona peor.',
    overlap: 'El solape cambia hacia dónde sale el chorro de la rendija y cuánto «ayuda» al flap.',
    flapNaca: 'Has cambiado la forma del flap.',
    rideF: up ? 'Al subir el fondo, el aire pasa por debajo con más holgura y menos velocidad: la succión del fondo baja.' : 'Al bajar el fondo, el aire pasa más rápido por debajo (efecto Venturi) y la presión baja: el coche se pega más al suelo. Con el hueco muy pequeño, el aire se frena y la carga cae.',
    rideR: up ? 'Subir la parte de atrás abre el túnel de debajo como un embudo: suele aumentar la carga, hasta que el aire se despega del fondo.' : 'Bajar la parte de atrás cierra el embudo del fondo.',
    diffAngle: up ? 'Un difusor más abierto frena el aire de debajo poco a poco y «tira» de más aire por el fondo, hasta que el ángulo es tanto que el aire se despega del difusor.' : 'Un difusor más cerrado tira de menos aire por el fondo, pero es más difícil que el aire se despegue.',
    frontAngle: up ? 'Más ángulo en el alerón delantero: más carga delante y más resistencia.' : 'Menos ángulo en el alerón delantero: menos carga delante y menos resistencia.',
    rearAngle: up ? 'Más ángulo en el alerón trasero: más carga atrás y más resistencia.' : 'Menos ángulo en el alerón trasero: menos carga atrás y menos resistencia.',
    frontWing: 'Has puesto o quitado el alerón delantero: cambia sobre todo la carga del morro.',
    rearWing: 'Has puesto o quitado el alerón trasero: cambia sobre todo la carga de atrás y la resistencia.',
    spin: up ? 'Más giro arrastra más el aire de un lado y frena el del otro: la diferencia de velocidad crea más fuerza lateral (efecto Magnus).' : 'Menos giro: menos diferencia de velocidad entre los lados y menos fuerza lateral.',
    plane: 'Has cambiado la orientación del corte: es otra vista del mismo modelo, así que las fuerzas no se pueden comparar directamente.',
    pos: 'Has movido el corte: cada sección del modelo tiene otra forma (por el centro, por una rueda, por un pontón…), y por eso cambian las fuerzas.',
    ride: up ? 'Más altura sobre el suelo: el aire pasa con más holgura por debajo y el efecto suelo se debilita.' : 'Menos altura sobre el suelo: el aire de debajo se acelera más (efecto suelo), hasta que el hueco es tan pequeño que se frena.',
    axleF: 'Solo cambia dónde se mide el reparto delante/detrás; las fuerzas son las mismas.',
    axleR: 'Solo cambia dónde se mide el reparto delante/detrás; las fuerzas son las mismas.',
    U: 'Más velocidad multiplica las fuerzas en newtons (crecen con el cuadrado de la velocidad), pero los coeficientes casi no cambian: la forma del flujo es la misma.',
    L: 'Has cambiado el tamaño real: cambian las fuerzas en newtons y el Re real, no los coeficientes de la simulación.',
    ReSim: up ? 'Con más Re el aire se comporta como menos viscoso: la capa de aire pegada a la superficie es más fina y suele despegarse más tarde.' : 'Con menos Re el aire se comporta como más viscoso: más rozamiento y el aire se despega antes.',
    res: 'Has cambiado la resolución. Si los resultados cambian mucho, la malla anterior era demasiado gruesa para este caso; si apenas cambian, ya estaba bien resuelto.',
    Ulat: 'Es un ajuste interno del método; si los resultados cambian mucho, conviene una velocidad de red más baja.',
    les: 'Has cambiado el modelo de turbulencia: afecta a cómo se mezcla el aire en la estela.',
    cs: 'Has cambiado la intensidad del modelo de turbulencia: más alta suaviza el flujo.',
    grid3: 'Has cambiado la malla 3D: si los resultados cambian mucho, la anterior era demasiado gruesa.',
    sym: 'Media maqueta: se simula medio coche con un espejo en el centro; ganas resolución si el coche es simétrico.',
  };
  return C[key] || null;
}

export class PlainAnalysis {
  constructor() { this.current = null; this.baseline = null; this.pending = null; this.report = null; this.history = []; }

  /** Se ha cambiado algo: el último estado estable pasa a ser la referencia para comparar. */
  onChange({ kind, keys }) {
    if (this.current && this.current.kind === kind) {
      if (!this.pending) this.baseline = this.current;
    } else if (!this.pending) this.baseline = null;
    const prev = this.pending && this.pending.kind === kind ? this.pending.keys : [];
    this.pending = { kind, keys: [...new Set([...prev, ...keys])] };
    this.current = null;
  }

  /** Nuevo estado estable (coeficientes medios tras el transitorio). */
  onSettled(state) {
    this.current = state;
    if (this.pending) {
      if (this.baseline && this.baseline.kind === state.kind) {
        this.report = { a: this.baseline, keys: this.pending.keys };
        this.history.unshift(this.report);
        if (this.history.length > 6) this.history.pop();
      }
      this.pending = null;
    }
    if (this.report) this.report.b = state;     // la comparación se afina mientras sigue promediando
  }

  clear() { this.current = this.baseline = this.pending = this.report = null; this.history = []; }

  /** HTML del panel. `live` = estado aún sin asentar (para el mensaje de espera). */
  render(live) {
    const parts = [];
    const cur = this.current;
    if (!cur) {
      const pr = live && Number.isFinite(live.progress) ? ` (${Math.round(100 * live.progress)} %)` : '';
      parts.push(card('Ahora mismo', `<p>Esperando a que el flujo se estabilice${pr}. Las cifras aún cambian; el análisis aparece en cuanto el aire «se asienta».</p>${this.pending ? '<p class="muted">Después compararé con el estado anterior para explicarte qué ha cambiado con tu ajuste.</p>' : ''}`));
    } else parts.push(card('Ahora mismo', describeState(cur)));
    if (this.report && this.report.b) parts.push(card('Qué ha cambiado con tu último ajuste', describeChange(this.report.a, this.report.b, this.report.keys), 'ana-change'));
    else if (cur && !this.report) parts.push(card('Qué ha cambiado', '<p class="muted">Cambia cualquier parámetro (por ejemplo, un ángulo o una altura). Cuando el flujo se estabilice otra vez, aquí te explicaré qué ha cambiado y por qué.</p>'));
    const old = this.history.slice(1).filter(r => r.b);
    if (old.length) parts.push(`<details class="ana-hist"><summary>Cambios anteriores (${old.length})</summary>${old.map(r => `<div class="ana-old">${describeChange(r.a, r.b, r.keys, true)}</div>`).join('')}</details>`);
    return parts.join('');
  }
}

const card = (title, body, cls = '') => `<section class="why-card ana ${cls}"><h4>${title}</h4>${body}</section>`;

/** Fuerzas en N (2D: por metro de anchura; 3D: totales). */
function forces(st) {
  const q = st.lp.q, L = st.lp.Lphys;
  if (st.dim === 3) return { v: -st.res.cl * q * st.Aref, d: st.res.cd * q * st.Aref, unit: 'N', per: '' };
  return { v: -st.res.cl * q * L, d: st.res.cd * q * L, unit: 'N', per: ' por metro de anchura' };
}

export function describeState(st) {
  const r = st.res, sense = forceSense(st), out = [];
  const F = forces(st);
  const what = st.kind === 'model' || st.kind === 'model3d' ? 'El modelo' : st.kind === 'car' ? 'El coche' : st.kind === 'cylinder' ? 'El cilindro' : st.kind === 'draw' ? 'El obstáculo' : 'El perfil';
  const spd = `${nf(st.flow.U, 0)} m/s`;
  if (sense === 'load') out.push(`${what} <b>genera carga</b> (empuja hacia el suelo): unos <b>${nf(Math.max(0, F.v), 0)} ${F.unit}</b>${F.per} a ${spd}, con <b>${nf(F.d, 0)} ${F.unit}</b> de resistencia.`);
  else if (sense === 'lift') out.push(`${what} <b>genera sustentación</b> (tira hacia arriba): unos <b>${nf(Math.max(0, -F.v), 0)} ${F.unit}</b>${F.per} a ${spd}, con <b>${nf(F.d, 0)} ${F.unit}</b> de resistencia.${st.kind === 'model' || st.kind === 'model3d' ? ' En un coche eso es malo: le quita agarre.' : ''}`);
  else out.push(`${what} frena el aire con <b>${nf(F.d, 0)} ${F.unit}</b>${F.per} de resistencia a ${spd}${Math.abs(r.cl) > 0.05 ? ` y lo empuja de lado con ${nf(Math.abs(F.v), 0)} ${F.unit}` : ''}.`);
  const eff = Math.abs(r.cl / r.cd);
  if (sense !== 'side' && Number.isFinite(eff) && Math.abs(r.cl) > 0.02) out.push(`Por cada newton de resistencia produce <b>${nf(eff, 1)} N</b> de ${sense === 'load' ? 'carga' : 'sustentación'}${eff > 8 ? ': es muy eficiente' : eff > 3 ? ': eficiencia razonable' : ': poca eficiencia (mucha resistencia para la fuerza que da)'}.`);
  // separación: distinguir burbujas (se despega y vuelve a pegarse) de la separación definitiva
  const wing = st.kind === 'airfoil' || st.kind === 'multi';
  const face = wing ? 'de la cara de succión' : 'de la parte de arriba';
  const seps1 = st.surf ? st.surf.seps.filter(s => s.side === 1 && s.elem === 0) : [];
  const final = seps1.filter(s => s.reatt == null).map(s => s.s), bubbles = seps1.filter(s => s.reatt != null);
  const pc = x => Math.round(100 * Math.min(1, Math.max(0, x)));
  if (st.kind === 'cylinder' && Number.isFinite(r.sep)) out.push(`El aire se despega del cilindro a unos <b>${nf(r.sep, 0)}°</b> del punto delantero y detrás queda una estela ancha de aire revuelto: de ahí sale casi toda la resistencia.`);
  else if (st.kind !== 'cylinder' && st.surf) {
    if (bubbles.length) out.push(`Hacia el ${pc(bubbles[0].s)} % de la longitud el aire se despega un momento y <b>vuelve a pegarse</b> hacia el ${pc(bubbles[0].reatt)} % (una «burbuja»): es típico de la velocidad reducida que se simula.`);
    if (final.length) {
      const p = pc(Math.min(...final));
      out.push(p > 85 ? `El aire va pegado hasta casi el final y se suelta en la parte trasera (${p} %): ahí empieza la estela.`
        : `El aire se despega ${face} hacia el <b>${p} %</b> de la longitud y ya no vuelve: detrás queda aire revuelto que añade resistencia${wing && p < 50 ? ' y le quita sustentación (pérdida)' : ''}.`);
    } else if (!bubbles.length && st.kind !== 'draw') out.push('No se ve separación en la parte de arriba: el aire sigue bien la forma del objeto hasta el final.');
  }
  // oscilación de las fuerzas
  if (Number.isFinite(st.clStd) && Math.abs(st.clStd) > Math.max(0.05, 0.1 * Math.abs(r.cl)) && !Number.isFinite(r.St)) {
    const F2 = forces({ ...st, res: { ...r, cl: st.clStd, cd: 0 } });
    out.push(`Las fuerzas <b>oscilan bastante</b> (±${nf(Math.abs(F2.v), 0)} ${F2.unit}${F2.per}): la estela se suelta a golpes, de forma irregular. Los valores de arriba son la media.`);
  }
  // remolinos
  if (Number.isFinite(r.St)) {
    const hz = st.lp.hz ? st.fHz : NaN;
    out.push(`La estela se suelta en <b>remolinos alternos</b>${Number.isFinite(hz) ? ` unas ${nf(hz, hz < 10 ? 1 : 0)} veces por segundo` : ''} (St = ${nf(r.St, 3)}): por eso las fuerzas oscilan${Number.isFinite(r.clAmp) && st.dim !== 3 ? ` ±${nf(Math.abs(r.clAmp * st.lp.q * st.lp.Lphys), 0)} N por metro de anchura` : ''}.`);
  }
  // presión mínima
  if (st.surf && st.surf.cpMinAt && Number.isFinite(st.surf.cpMin)) {
    const s = st.surf.cpMinAt.s, side = st.surf.cpMinAt.side;
    const where = st.kind === 'cylinder' ? `a unos ${nf(s, 0)}°` : `hacia el ${Math.round(100 * Math.min(1, Math.max(0, s)))} % de la longitud`;
    const face = st.kind === 'car' || st.kind === 'model' || st.kind === 'model3d' ? (side === 1 ? 'en la parte de arriba' : 'en la parte de abajo') : side === 1 ? 'en la cara superior' : 'en la cara inferior';
    out.push(`La zona que más «chupa» (presión más baja, ${nf(st.surf.cpMin * st.lp.q, 0)} Pa respecto al aire libre) está ${face}, ${where}.${st.kind === 'car' && side === -1 ? ' Es la garganta del túnel del fondo: ahí nace la carga.' : ''}`);
  }
  // reparto
  if (Number.isFinite(r.balance) && sense === 'load') out.push(`El <b>${nf(100 * r.balance, 0)} %</b> de la carga cae sobre el eje delantero${r.balance > 0.6 ? ': el morro se agarra mucho más que la cola (tenderá a sobrevirar en curva rápida)' : r.balance < 0.35 ? ': la carga está muy atrás (tenderá a subvirar en curva rápida)' : ''}.`);
  if (st.extra) out.push(...st.extra);
  const ratio = st.lp.RePhys / st.lp.ReSim;
  out.push(`<span class="muted">Recuerda: es ${st.dim === 3 ? 'una simulación 3D con una malla gruesa' : 'un corte 2D'} a un Re ${ratio > 1.5 ? `${nf(ratio, 0)} veces menor que el real` : 'similar al real'}. Fíjate en las tendencias más que en los valores exactos.</span>`);
  return `<ul>${out.map(x => `<li>${x}</li>`).join('')}</ul>`;
}

export function describeChange(a, b, keys, compact = false) {
  // en coches y modelos (y alas invertidas) lo útil es la carga hacia el suelo, aunque el resultado sea sustentación
  const carLike = ['car', 'model', 'model3d'].includes(b.kind) || b.params.inverted;
  const sense = carLike ? 'load' : (b.kind === 'cylinder' || b.kind === 'draw') ? 'side' : 'lift';
  const ch = [];
  for (const k of keys) {
    const from = k in a.params ? a.params[k] : a.flow[k], to = k in b.params ? b.params[k] : b.flow[k];
    const [lab, unit] = LABELS[k] || [k, ''];
    if (from === undefined && to === undefined) { if (LABELS[k]) ch.push({ k, lab, unit: '', from: null, to: null, dir: 0 }); continue; }   // p. ej. el dibujo
    if (JSON.stringify(from) === JSON.stringify(to)) continue;
    ch.push({ k, lab, unit, from, to, dir: typeof from === 'number' && typeof to === 'number' ? Math.sign(to - from) : 0 });
  }
  if (!ch.length) return '<p class="muted">No hay diferencias de parámetros respecto al estado anterior.</p>';
  const head = `Has cambiado ${ch.map(c => (c.from === null ? `<b>${c.lab}</b>` : `<b>${c.lab}</b> (${showVal(c.from)}${c.unit} → ${showVal(c.to)}${c.unit})`)).join(', ')}.`;
  if (ch.some(c => c.k === 'plane')) return `<p>${head}</p><p>${cause('plane')}</p>`;
  const A = a.res, B = b.res;
  const sgn = sense === 'load' ? -1 : 1;
  const fa = sgn * A.cl, fb = sgn * B.cl;              // fuerza útil (positiva = la buscada)
  const noise = Math.max(a.clStd || 0, b.clStd || 0, 0.008, 0.02 * Math.abs(fa));
  const dF = fb - fa, dFp = Math.abs(fa) > 0.02 ? 100 * dF / Math.abs(fa) : NaN;
  const dD = B.cd - A.cd, dDp = 100 * dD / Math.abs(A.cd || 1);
  const sig = Math.abs(dF) > 1.5 * noise;
  const fname = sense === 'load' ? 'carga' : sense === 'lift' ? 'sustentación' : 'fuerza lateral';
  const eff = x => Math.abs(x.cl / x.cd);
  const lines = [];
  const bothDown = A.cl < 0 && B.cl < 0, bothUp = A.cl > 0 && B.cl > 0;
  if (sense === 'load' && sig && !bothDown) {
    // hay (o había) sustentación: explicarlo en esos términos
    if (bothUp) lines.push(`El modelo genera <b>${dF > 0 ? 'menos' : 'más'} sustentación</b> (${pct(-dFp)}, Cl ${nf(A.cl, 3)} → ${nf(B.cl, 3)}): ${dF > 0 ? 'bien, se levanta menos' : 'malo para un coche, le quita agarre'}.`);
    else lines.push(`La fuerza vertical cambia de sentido: ${A.cl < 0 ? 'antes empujaba hacia el suelo y ahora tira hacia arriba' : 'antes tiraba hacia arriba y ahora empuja hacia el suelo'} (Cl ${nf(A.cl, 3)} → ${nf(B.cl, 3)}).`);
  } else if (sense !== 'side') lines.push(sig ? `La <b>${fname} ${dF > 0 ? 'sube' : 'baja'} ${pct(dFp)}</b> (Cl ${nf(A.cl, 3)} → ${nf(B.cl, 3)}).`
    : `La ${fname} <b>apenas cambia</b> (${pct(dFp, 1)}): está dentro de la oscilación natural del flujo, así que no es un cambio fiable.`);
  lines.push(Math.abs(dDp) < 1 ? 'La resistencia se queda prácticamente igual.' : `La <b>resistencia ${dD > 0 ? 'sube' : 'baja'} ${pct(dDp)}</b> (Cd ${nf(A.cd, 4)} → ${nf(B.cd, 4)}).`);
  if (sense !== 'side' && !(sense === 'load' && !bothDown) && Number.isFinite(eff(A)) && Number.isFinite(eff(B)) && Math.abs(A.cl) > 0.02) {
    const e0 = eff(A), e1 = eff(B);
    if (Math.abs(e1 - e0) / e0 > 0.02) lines.push(`La eficiencia ${e1 > e0 ? 'mejora' : 'empeora'}: de ${nf(e0, 1)} a ${nf(e1, 1)} N de ${fname} por cada N de resistencia.`);
  }
  if (Number.isFinite(A.balance) && Number.isFinite(B.balance) && Math.abs(B.balance - A.balance) > 0.01 && sense === 'load' && bothDown)
    lines.push(`El reparto se mueve <b>${B.balance > A.balance ? 'hacia delante' : 'hacia atrás'}</b>: ${nf(100 * A.balance, 0)} % → ${nf(100 * B.balance, 0)} % delante.`);
  if (Number.isFinite(A.sep) && Number.isFinite(B.sep) && Math.abs(B.sep - A.sep) > 0.03 && b.kind !== 'cylinder')
    lines.push(`El aire se despega <b>${B.sep < A.sep ? 'antes' : 'más tarde'}</b> (del ${Math.round(100 * A.sep)} % al ${Math.round(100 * B.sep)} % de la longitud)${B.sep < A.sep ? ': más aire revuelto detrás' : ': el flujo va más pegado'}.`);
  else if (!Number.isFinite(A.sep) && Number.isFinite(B.sep) && b.kind !== 'cylinder') lines.push(`Ahora el aire <b>se despega</b> hacia el ${Math.round(100 * B.sep)} % de la longitud (antes no se despegaba).`);
  else if (Number.isFinite(A.sep) && !Number.isFinite(B.sep) && b.kind !== 'cylinder') lines.push('Ahora el aire ya <b>no se despega</b>: el flujo sigue toda la superficie.');
  if (Number.isFinite(A.St) && Number.isFinite(B.St) && Math.abs(B.St - A.St) / A.St > 0.05) lines.push(`Los remolinos de la estela se sueltan ${B.St > A.St ? 'más deprisa' : 'más despacio'} (St ${nf(A.St, 3)} → ${nf(B.St, 3)}).`);
  if (Number.isFinite(A.cpMin) && Number.isFinite(B.cpMin) && Math.abs(B.cpMin - A.cpMin) > 0.1) lines.push(`La zona de más succión ${B.cpMin < A.cpMin ? 'chupa más' : 'chupa menos'} (Cp mínimo ${nf(A.cpMin, 2)} → ${nf(B.cpMin, 2)}).`);
  // causa física y si cuadra con lo esperado
  const why = [];
  for (const c of ch) {
    const t = cause(c.k, c.dir, sense);
    if (t) why.push(t);
  }
  const main = ch[0];
  const expectUp = { alpha: 1, flapAngle: 1, flapChord: 1, frontAngle: 1, rearAngle: 1, diffAngle: 1, spin: 1, ReSim: 0, hc: -1, rideF: -1, ride: -1 }[main.k];
  if (expectUp && main.dir && sense !== 'side' && sig) {
    const expected = expectUp * main.dir > 0 ? dF > 0 : dF < 0;
    if (!expected) {
      if (['alpha', 'flapAngle', 'diffAngle', 'frontAngle', 'rearAngle'].includes(main.k) && main.dir > 0) why.push('<b>Ojo:</b> aquí ha pasado lo contrario de lo habitual. Has superado el punto óptimo: el aire ya no puede seguir la superficie, se despega y la fuerza cae (mira el punto de separación en la vista).');
      else if (['hc', 'rideF', 'ride'].includes(main.k) && main.dir < 0) why.push(`<b>Ojo:</b> al acercarlo al suelo ${sense === 'load' ? 'se pega menos, no más' : 'la fuerza ha bajado'}. El hueco ya es tan pequeño que el aire se frena en lugar de acelerarse: has pasado el punto óptimo de altura.`);
      else why.push('<b>Ojo:</b> el resultado va al revés de lo habitual para este cambio; revisa si el flujo está bien resuelto (resolución) o si hay separación.');
    }
  }
  // veredicto
  let verdict = '';
  if (sense !== 'side' && sig) {
    const gainF = dF > 0, gainD = dD < 0;
    const good = sense === 'load' ? 'el coche se pega más al suelo' : `más ${fname}`, bad = sense === 'load' ? 'el coche se pega menos al suelo' : `menos ${fname}`;
    if (gainF && gainD) verdict = `Mejora en todo: ${good} y frena menos el aire.`;
    else if (!gainF && !gainD && Math.abs(dDp) >= 1) verdict = `Empeora en todo: ${bad} y hay más resistencia. Probablemente convenga deshacerlo.`;
    else if (gainF) verdict = `${good[0].toUpperCase() + good.slice(1)} a cambio de ${Math.abs(dDp) < 1 ? 'casi nada de' : `un ${nf(Math.abs(dDp), 0)} % más de`} resistencia: compensa si buscas ${sense === 'load' ? 'agarre en curva' : 'fuerza'} más que velocidad punta.`;
    else verdict = `${bad[0].toUpperCase() + bad.slice(1)}${Math.abs(dDp) < 1 ? ' y la resistencia no cambia: no compensa.' : `, aunque la resistencia baja un ${nf(Math.abs(dDp), 0)} %: útil en rectas largas, peor en curvas.`}`;
  } else if (sense === 'side') verdict = Math.abs(dDp) >= 1 ? `En resumen: ${dD < 0 ? 'menos' : 'más'} resistencia.` : '';
  else verdict = 'En resumen: este cambio no tiene un efecto apreciable en la fuerza.';
  if (compact) return `<p>${head}</p><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>${verdict ? `<p><b>${verdict}</b></p>` : ''}`;
  return `<p>${head}</p><ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>${why.length ? `<p class="ana-why"><b>Por qué:</b> ${why.join(' ')}</p>` : ''}${verdict ? `<p class="ana-verdict">${verdict}</p>` : ''}`;
}
