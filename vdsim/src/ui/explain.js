// Motor de explicaciones del panel "¿Por qué?".
// Compara el modelo cuasi-estático antes/después de un cambio de setup y redacta, en lenguaje de
// ingeniero, qué cambia en el comportamiento: carga por eje, balance aero, LLTD, subviraje/sobreviraje,
// frenada, tracción, velocidad punta y tiempo de vuelta estimado.

import { buildCar, diffSetups, SETUP_DEFS } from '../physics/setup.js';
import { QSS } from '../physics/qss.js';
import { speedProfile } from '../ai/speedprofile.js';
import { planProfile } from '../ai/driverPlan.js';
import { muY, corneringStiffness, dpiOf } from '../physics/pacejka.js';

const G = 9.81;
const f1 = x => x.toFixed(1), f2 = x => x.toFixed(2), f0 = x => x.toFixed(0), f3 = x => x.toFixed(3);
const sgn = (x, d = 1) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(d);

/**
 * Métricas de un setup (todas en unidades de ingeniería).
 * @param drive opcional { track, corners }: el tiempo estimado usa también los ajustes del piloto por curva
 */
export function analyzeSetup(setup, line, drive = null) {
  const car = buildCar(setup);
  const q = new QSS(car);
  const rep = q.report();
  const out = { setup, rep };
  if (line) {
    const tab = q.ggTables(100, 2);
    const prof = drive && drive.track
      ? planProfile(line, tab, drive.corners || {}, { track: drive.track, qss: q, push: 0.97 }).profile
      : speedProfile(line, tab, { push: 0.97, pushBrake: 0.95 });
    out.lapTime = prof.time;
    out.profile = prof;
  }
  // momento de guiñada del diferencial a la salida de una curva lenta (2ª, 60 % de par, 90 km/h)
  const p = car.p;
  const Tin = 0.6 * 520 * p.gears[1] * p.finalDrive * p.driveEff;
  const Tlock = car.diffPreload + car.diffPower * Tin;
  out.diffYaw = p.tr * Tlock / p.R[2];       // N·m (signo: se opone al giro)
  const TcoastIn = 60 * p.gears[2] * p.finalDrive;
  out.diffYawCoast = p.tr * (car.diffPreload + car.diffCoast * TcoastIn) / p.R[2];
  out.car = car;
  return out;
}

function balanceWord(b) {
  // b = margen trasero − margen delantero en el límite: > 0 subvirador, < 0 sobrevirador
  const w = b > 0.12 ? 'claramente subvirador' : b > 0.03 ? 'ligeramente subvirador' : b < -0.12 ? 'claramente sobrevirador' : b < -0.03 ? 'ligeramente sobrevirador' : 'neutro';
  return `${w} (${b >= 0 ? '+' : '−'}${Math.abs(b * 100).toFixed(1)} %)`;
}

function sectorDelta(A, B, line, track) {
  if (!A.profile || !B.profile || !track) return null;
  const idx = s => {
    let best = 0, bd = Infinity;
    for (let i = 0; i < line.N; i++) { const d = Math.abs(line.sCentre[i] - s); if (d < bd) { bd = d; best = i; } }
    return best;
  };
  const b = track.sectors.map(idx);
  const sec = (P, k) => (k < 2 ? P.t[b[k + 1]] - P.t[b[k]] : P.t[line.N] - P.t[b[2]]);
  return [0, 1, 2].map(k => sec(B.profile, k) - sec(A.profile, k));
}

/**
 * Explica el cambio de setup A → B.
 * @returns {changes, headline, paragraphs[], metrics[], verdict}
 */
export function explainChange(setupA, setupB, line, track, cache = {}) {
  const A = cache.A || analyzeSetup(setupA, line, cache.drive);
  const B = analyzeSetup(setupB, line, cache.drive);
  const changes = [...diffSetups(setupA, setupB), ...kitChanges(setupA, setupB)];
  const ra = A.rep, rb = B.rep;
  const par = [];

  for (const ch of changes) par.push(...explainParam(ch, A, B));

  // balance global en el límite
  const names = ['curva lenta (90 km/h)', 'curva media (150 km/h)', 'curva rápida (230 km/h)'];
  const bal = ra.ay.map((x, i) => ({ name: names[i], a: x.balance, b: rb.ay[i].balance, ayA: x.ay / G, ayB: rb.ay[i].ay / G, limA: x.limit, limB: rb.ay[i].limit }));
  const balTxt = bal.map(x => {
    const d = x.b - x.a;
    const tend = Math.abs(d) < 0.004 ? 'sin cambio apreciable' : d > 0 ? 'se desplaza hacia el subviraje' : 'se desplaza hacia el sobreviraje';
    return `<li><b>${x.name}</b>: ${tend} (${balanceWord(x.a)} → ${balanceWord(x.b)}; eje que satura primero: ${x.limB === 'front' ? 'delantero' : 'trasero'}); a<sub>y,máx</sub> ${f2(x.ayA)} → ${f2(x.ayB)} g</li>`;
  }).join('');
  par.push(`<p><b>Balance en el límite</b> (modelo cuasi-estático por eje: el coche subvira si el eje delantero agota su adherencia antes que el trasero; entre paréntesis, reserva de adherencia del eje trasero menos la del delantero):</p><ul>${balTxt}</ul>`);

  const dLap = B.lapTime - A.lapTime;
  const secs = sectorDelta(A, B, line, track);
  const verdict = Number.isFinite(dLap)
    ? `Tiempo estimado (lap-sim de masa puntual con el g-g-V del setup): ${dLap <= 0 ? 'gana' : 'pierde'} ${Math.abs(dLap).toFixed(3)} s` +
      (secs ? ` — S1 ${sgn(secs[0], 3)} s, S2 ${sgn(secs[1], 3)} s, S3 ${sgn(secs[2], 3)} s.` : '.')
    : '';

  const metrics = [
    ['ClA a 250 km/h', f3(ra.aero250.clA), f3(rb.aero250.clA), 'm²'],
    ['CdA', f3(ra.aero250.cdA), f3(rb.aero250.cdA), 'm²'],
    ['Eficiencia L/D', f2(ra.aero250.efficiency), f2(rb.aero250.efficiency), ''],
    ['Balance aero (del.) 250 km/h', f1(ra.aero250.balance * 100), f1(rb.aero250.balance * 100), '%'],
    ['Downforce del./tras. 250 km/h', `${f0(ra.aero250.Ff)} / ${f0(ra.aero250.Fr)}`, `${f0(rb.aero250.Ff)} / ${f0(rb.aero250.Fr)}`, 'N'],
    ['Altura del./tras. 250 km/h', `${f1(ra.aero250.rhF * 1000)} / ${f1(ra.aero250.rhR * 1000)}`, `${f1(rb.aero250.rhF * 1000)} / ${f1(rb.aero250.rhR * 1000)}`, 'mm'],
    ['Rigidez balanceo del./tras.', `${f0(ra.KphiF)} / ${f0(ra.KphiR)}`, `${f0(rb.KphiF)} / ${f0(rb.KphiR)}`, 'N·m/°'],
    ['LLTD delantera (1 g)', f1(ra.lltd * 100), f1(rb.lltd * 100), '%'],
    ['Gradiente de balanceo', f2(ra.rollGrad), f2(rb.rollGrad), '°/g'],
    ['K_us 90 / 230 km/h', `${f3(ra.kus90)} / ${f3(ra.kus230)}`, `${f3(rb.kus90)} / ${f3(rb.kus230)}`, '°/g'],
    ['a_y máx 90 / 230 km/h', `${f2(ra.ay[0].ay / G)} / ${f2(ra.ay[2].ay / G)}`, `${f2(rb.ay[0].ay / G)} / ${f2(rb.ay[2].ay / G)}`, 'g'],
    ['Frenada máx 250 km/h', f2(ra.brk250.D / G), f2(rb.brk250.D / G), 'g'],
    ['Reparto ideal 250 / 100 km/h', `${f1(ra.brk250.idealBias)} / ${f1(ra.brk100.idealBias)}`, `${f1(rb.brk250.idealBias)} / ${f1(rb.brk100.idealBias)}`, '%'],
    ['Tracción máx 80 km/h', f2(ra.acc80.A / G), f2(rb.acc80.A / G), 'g'],
    ['Velocidad punta', f1(ra.vTop), f1(rb.vTop), 'km/h'],
    ['Frec. heave del./tras.', `${f2(ra.fHeaveF)} / ${f2(ra.fHeaveR)}`, `${f2(rb.fHeaveF)} / ${f2(rb.fHeaveR)}`, 'Hz'],
    ['Tiempo estimado', Number.isFinite(A.lapTime) ? fmtLap(A.lapTime) : '-', Number.isFinite(B.lapTime) ? fmtLap(B.lapTime) : '-', ''],
  ];

  const headline = changes.length
    ? changes.map(c => (c.kit ? `${c.def.label}: ${c.from} → ${c.to}` : `${c.def.label}: ${fmtVal(c.from, c.def)} → ${fmtVal(c.to, c.def)}`)).join(' · ')
    : 'Sin cambios';
  return { changes, headline, paragraphs: par, metrics, verdict, dLap, A, B };
}

export function fmtLap(t) {
  if (!Number.isFinite(t)) return '—';
  const m = Math.floor(t / 60), s = t - 60 * m;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
/** Cambios de alerón importado de AeroLab (setup.aeroKit), como pseudo-parámetros del setup. */
function kitChanges(a, b) {
  const out = [];
  for (const role of ['front', 'rear']) {
    const wa = a.aeroKit && a.aeroKit[role], wb = b.aeroKit && b.aeroKit[role];
    if (JSON.stringify(wa || null) === JSON.stringify(wb || null)) continue;
    const label = role === 'front' ? 'Alerón delantero' : 'Alerón trasero';
    out.push({ key: 'aeroKit', kit: true, role, def: { label }, from: wa ? `«${wa.name}» (AeroLab)` : 'de serie', to: wb ? `«${wb.name}» (AeroLab)` : 'de serie', wa, wb });
  }
  return out;
}

function fmtVal(v, d) { return `${d.step < 1 ? v.toFixed(d.step < 0.1 ? 2 : 1) : v} ${d.unit}`; }

function explainParam(ch, A, B) {
  const ra = A.rep, rb = B.rep, k = ch.key, up = ch.to > ch.from;
  const out = [];
  const a25 = ra.aero250, b25 = rb.aero250;
  const dBal = (b25.balance - a25.balance) * 100;
  const dCl = b25.clA - a25.clA, dCd = b25.cdA - a25.cdA, dV = rb.vTop - ra.vTop;
  const fastA = ra.ay[2], fastB = rb.ay[2], slowA = ra.ay[0], slowB = rb.ay[0];
  const tyre = A.car.tyre;
  switch (k) {
    case 'aeroKit': {
      const front = ch.role === 'front';
      const dComp = front ? b25.clFW - a25.clFW : b25.clRW - a25.clRW;
      const dCdComp = front ? b25.cdFW - a25.cdFW : b25.cdRW - a25.cdRW;
      const w = ch.wb;
      out.push(`<p><b>${front ? 'Alerón delantero' : 'Alerón trasero'} ${w ? 'importado de AeroLab' : 'de serie de nuevo'}.</b> ` +
        (w ? `Mapa calculado con la red de vórtices (${w.geom.naca}, ${w.geom.span} × ${w.geom.chord} m, α = ${w.geom.alpha}°${w.ground ? `, ${(w.hDesign * 100).toFixed(1)} cm sobre el suelo` : ''}; c<sub>d0</sub> = ${w.cd0}${w.hEP ? `, placas de ${w.hEP} m` : ''}). ` : '') +
        `A 250 km/h el ClA del alerón cambia ${sgn(dComp, 3)} m² y su CdA ${sgn(dCdComp, 3)} m²; el coche entero, ClA ${sgn(dCl, 3)} m² y CdA ${sgn(dCd, 3)} m² ` +
        `(${sgn((b25.Ff + b25.Fr) - (a25.Ff + a25.Fr), 0)} N de carga). El balance aero pasa de ${f1(a25.balance * 100)} % a ${f1(b25.balance * 100)} % delante (${sgn(dBal, 1)} %).</p>`);
      out.push(`<p>En curva rápida (230 km/h) el balance pasa de ${balanceWord(fastA.balance)} a ${balanceWord(fastB.balance)}; en lenta (90 km/h), de ${balanceWord(slowA.balance)} a ${balanceWord(slowB.balance)}. ` +
        `Velocidad punta ${sgn(dV, 1)} km/h; eficiencia L/D ${f2(a25.efficiency)} → ${f2(b25.efficiency)}.` +
        (w && front && w.ground ? ' El alerón importado sigue la altura del morro: al bajar el coche con la carga, gana efecto suelo, como el de serie.' : '') + '</p>');
      if (w) out.push(`<p class="muted">Límites: la red de vórtices no tiene viscosidad (no ve la pérdida) y la resistencia de perfil y las placas son correcciones estimadas. Sirve para comparar alerones entre sí, no para cifras exactas.</p>`);
      break;
    }
    case 'frontWing':
    case 'rearWing': {
      const front = k === 'frontWing';
      const dComp = front ? b25.clFW - a25.clFW : b25.clRW - a25.clRW;
      out.push(`<p><b>${front ? 'Alerón delantero' : 'Alerón trasero'} ${up ? 'más cargado' : 'menos cargado'}.</b> ` +
        `El ClA del alerón cambia ${sgn(dComp, 3)} m² y el total ${sgn(dCl, 3)} m² (a 250 km/h: ${sgn((b25.Ff + b25.Fr) - (a25.Ff + a25.Fr), 0)} N de carga). ` +
        `Como el alerón actúa ${front ? 'por delante del eje delantero, carga el eje delantero y descarga ligeramente el trasero' : 'por detrás del eje trasero, carga el eje trasero y descarga ligeramente el delantero (efecto palanca)'}: ` +
        `el balance aero pasa de ${f1(a25.balance * 100)} % a ${f1(b25.balance * 100)} % delante (${sgn(dBal, 1)} %).</p>`);
      out.push(`<p>Consecuencia en el límite: la carga aero escala con v², así que el efecto es grande en curva rápida y casi nulo en lenta. ` +
        `A 230 km/h el balance pasa de ${balanceWord(fastA.balance)} a ${balanceWord(fastB.balance)} ` +
        `(${(fastB.balance - fastA.balance) > 0 ? 'más subviraje: el eje trasero gana reserva relativa' : 'más sobreviraje/menos subviraje: el eje delantero gana reserva relativa'}); ` +
        `a 90 km/h apenas cambia (${balanceWord(slowA.balance)} → ${balanceWord(slowB.balance)}).</p>`);
      out.push(`<p>Coste: CdA ${sgn(dCd, 3)} m² (resistencia inducida ∝ ClA²) → velocidad punta ${sgn(dV, 1)} km/h. ` +
        `Eficiencia L/D ${f2(a25.efficiency)} → ${f2(b25.efficiency)}.</p>`);
      break;
    }
    case 'rideF':
    case 'rideR': {
      const rakeA = (a25.rhR - a25.rhF) * 1000, rakeB = (b25.rhR - b25.rhF) * 1000;
      out.push(`<p><b>Altura ${k === 'rideF' ? 'delantera' : 'trasera'} ${up ? 'mayor' : 'menor'}.</b> ` +
        `A 250 km/h el coche queda a ${f1(b25.rhF * 1000)} / ${f1(b25.rhR * 1000)} mm (del./tras.), rake dinámico ${f1(rakeA)} → ${f1(rakeB)} mm. ` +
        `El suelo trabaja a una altura efectiva de ${f1(a25.hEff)} → ${f1(b25.hEff)} mm (óptimo ≈ 12 mm; por debajo entra en pérdida y puede tocar el tablón). ` +
        `ClA ${sgn(dCl, 3)} m², balance ${sgn(dBal, 1)} % (más rake adelanta el centro de presiones del suelo).</p>`);
      if (b25.rhF < 0.004 || b25.rhR < 0.004) out.push(`<p class="warn">⚠ A alta velocidad el fondo plano roza el asfalto: fricción del tablón y pérdida brusca de carga (inestable en frenada).</p>`);
      out.push(`<p>Mecánicamente, la altura también sube/baja el CdG efectivo: más altura → algo más de transferencia de carga; aquí domina el efecto aero.</p>`);
      break;
    }
    case 'springF':
    case 'springR': {
      const fr = k === 'springF';
      out.push(`<p><b>Muelle ${fr ? 'delantero' : 'trasero'} ${up ? 'más rígido' : 'más blando'}.</b> ` +
        `Frecuencia de heave ${fr ? `${f2(ra.fHeaveF)} → ${f2(rb.fHeaveF)}` : `${f2(ra.fHeaveR)} → ${f2(rb.fHeaveR)}`} Hz. ` +
        `Plataforma aero: a 250 km/h el eje ${fr ? 'delantero' : 'trasero'} baja ${fr ? `${f1((A.car.rideF0 - a25.rhF) * 1000)} → ${f1((B.car.rideF0 - b25.rhF) * 1000)}` : `${f1((A.car.rideR0 - a25.rhR) * 1000)} → ${f1((B.car.rideR0 - b25.rhR) * 1000)}`} mm, ` +
        `lo que cambia el ClA ${sgn(dCl, 3)} m² y el balance ${sgn(dBal, 1)} %.</p>`);
      out.push(`<p>En balanceo, el muelle aporta rigidez al eje: la LLTD delantera pasa de ${f1(ra.lltd * 100)} % a ${f1(rb.lltd * 100)} %. ` +
        `Con un neumático sensible a la carga (μ cae al aumentar Fz), el eje que soporta más transferencia pierde capacidad lateral → ` +
        `${(rb.lltd - ra.lltd) > 0 ? 'más subviraje en curva lenta/media' : 'menos subviraje (o más sobreviraje) en curva lenta/media'}. ` +
        `Contrapartida: un muelle rígido transmite más variación de carga en baches y pianos (menos agarre mecánico medio); uno blando deja caer la plataforma aero.</p>`);
      break;
    }
    case 'arbF':
    case 'arbR': {
      const fr = k === 'arbF';
      out.push(`<p><b>Barra estabilizadora ${fr ? 'delantera' : 'trasera'} ${up ? 'más rígida' : 'más blanda'}.</b> ` +
        `Rigidez a balanceo ${fr ? `delantera ${f0(ra.KphiF)} → ${f0(rb.KphiF)}` : `trasera ${f0(ra.KphiR)} → ${f0(rb.KphiR)}`} N·m/°; ` +
        `gradiente de balanceo ${f2(ra.rollGrad)} → ${f2(rb.rollGrad)} °/g. ` +
        `La distribución de transferencia lateral (LLTD) delantera pasa de ${f1(ra.lltd * 100)} % a ${f1(rb.lltd * 100)} %.</p>`);
      out.push(`<p>Por la sensibilidad a la carga del neumático, el eje con más transferencia pierde agarre: ` +
        `gradiente de subviraje K_us ${f3(ra.kus90)} → ${f3(rb.kus90)} °/g (90 km/h) y en el límite a 90 km/h ${balanceWord(slowA.balance)} → ${balanceWord(slowB.balance)}. ` +
        `Las barras no cambian la carga vertical media ni la plataforma aero (no actúan en heave), por eso son la herramienta fina de balance mecánico.</p>`);
      break;
    }
    case 'pressF':
    case 'pressR': {
      const fr = k === 'pressF';
      const pa = ch.from, pb = ch.to;
      const muA = muY(tyre, 3500, dpiOf(tyre, pa)), muB = muY(tyre, 3500, dpiOf(tyre, pb));
      const kyA = corneringStiffness(tyre, 3500, dpiOf(tyre, pa)), kyB = corneringStiffness(tyre, 3500, dpiOf(tyre, pb));
      out.push(`<p><b>Presión ${fr ? 'delantera' : 'trasera'} ${pa.toFixed(2)} → ${pb.toFixed(2)} bar.</b> ` +
        `μ pico ${f3(muA)} → ${f3(muB)} (${sgn((muB / muA - 1) * 100, 1)} %; óptimo ≈ 1.55 bar), rigidez de deriva ${sgn((kyB / kyA - 1) * 100, 1)} % ` +
        `(respuesta más ${kyB > kyA ? 'rápida' : 'lenta'}), rigidez vertical del neumático ${up ? 'mayor' : 'menor'} y resistencia a la rodadura ${up ? 'menor' : 'mayor'}.</p>`);
      out.push(`<p>Efecto en balance: el eje ${fr ? 'delantero' : 'trasero'} ${muB > muA ? 'gana' : 'pierde'} adherencia → ` +
        `${(fr ? muB > muA : muB < muA) ? 'menos subviraje / más sobreviraje' : 'más subviraje / menos sobreviraje'}. ` +
        `En el límite a 150 km/h: ${balanceWord(ra.ay[1].balance)} → ${balanceWord(rb.ay[1].balance)}.</p>`);
      break;
    }
    case 'brakeBias': {
      out.push(`<p><b>Reparto de frenada ${ch.from} % → ${ch.to} % delante.</b> ` +
        `Reparto ideal (ambos ejes al límite a la vez): ${f1(rb.brk250.idealBias)} % a 250 km/h y ${f1(rb.brk100.idealBias)} % a 100 km/h ` +
        `(a alta velocidad la carga aero trasera hace que el ideal se desplace atrás). ` +
        `Deceleración máxima a 250 km/h ${f2(ra.brk250.D / G)} → ${f2(rb.brk250.D / G)} g, a 100 km/h ${f2(ra.brk100.D / G)} → ${f2(rb.brk100.D / G)} g; ` +
        `bloquea primero el eje ${rb.brk100.lockAxle === 'front' ? 'delantero' : 'trasero'} en frenada lenta.</p>`);
      out.push(`<p>${up ? 'Más reparto delantero: entrada de curva más estable (si algo bloquea es el eje delantero → el coche sigue recto, subviraje en entrada), pero se pierde frenada si se pasa del ideal.'
        : 'Más reparto trasero: el coche rota mejor en la entrada (ayuda a girar en apoyo), pero si se pasa del ideal bloquea el eje trasero → sobreviraje en frenada, muy inestable.'}</p>`);
      break;
    }
    case 'diffPower':
    case 'diffPreload':
    case 'diffCoast': {
      const coast = k === 'diffCoast';
      out.push(`<p><b>${ch.def.label} ${fmtVal(ch.from, ch.def)} → ${fmtVal(ch.to, ch.def)}.</b> ` +
        (coast
          ? `En retención (sin gas, frenando) el diferencial bloquea con más par: momento de guiñada estabilizador estimado ${f0(A.diffYawCoast)} → ${f0(B.diffYawCoast)} N·m. Entrada de curva más estable y menos rotación (más subviraje en entrada); con poco bloqueo el coche rota mejor pero puede soltar la trasera al levantar.`
          : `A la salida de una curva lenta en 2ª con 60 % de par, el bloqueo transfiere par a la rueda interior (más lenta): momento de guiñada que se opone al giro ${f0(A.diffYaw)} → ${f0(B.diffYaw)} N·m. ` +
            `${up ? 'Más tracción (la rueda interior descargada patina menos) pero más subviraje en tracción.' : 'Menos subviraje en tracción y mejor rotación, a costa de patinar la rueda interior en salidas lentas.'}`) +
        `</p><p>Este efecto no aparece en el modelo cuasi-estático (que supone tracción ideal): se ve en la simulación dinámica — compara la deriva trasera, el deslizamiento κ trasero y la velocidad de salida en la telemetría.</p>`);
      break;
    }
  }
  return out;
}
