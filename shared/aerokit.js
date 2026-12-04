// «Del túnel a la pista»: alerones diseñados en AeroLab (Ala 3D, red de vórtices) que VD-Sim puede montar en el coche.
//
// Un alerón exportado es un mapa aerodinámico en unidades de coche (m²), no los coeficientes del ala:
//   clA(h) = −C_L·S   (carga hacia abajo positiva, como en VD-Sim)
//   cdA(h) = (C_Di,placas + c_d0)·S
// tabulado frente a la altura h del alerón sobre el suelo (solo el delantero; el trasero va lejos del suelo).
//
// Correcciones fuera del método de vórtices (que no tiene viscosidad), declaradas en la interfaz:
//   · resistencia de perfil c_d0 (rozamiento y forma del perfil), un valor típico que elige el usuario;
//   · placas laterales de altura h_ep: la resistencia inducida se divide por (1 + 1,9·h_ep/b), la corrección
//     empírica clásica de alargamiento efectivo con placas (Hoerner). La carga no se corrige (es conservador).
//
// En VD-Sim la altura del alerón delantero sigue a la del coche (incluido el cabeceo):
//   h = h_diseño + (rhF − 0,030) − (x_FW/L)·((rhR − rhF) − rake_nominal)
// donde h_diseño es la altura que tenía el ala en AeroLab, con el coche a su altura de referencia (30 mm delante).

export const KIT_KEY = 'suite.aerokit.v1';
export const RHF_REF = 0.030;              // altura delantera de referencia del coche [m] (la del alerón de serie)
export const ENDPLATE_K = 1.9;             // corrección de placas laterales (Hoerner)
const H_STEP = 0.005;                      // paso de la tabla de alturas [m]

/** Factor que divide la resistencia inducida por tener placas laterales de altura hEP en un ala de envergadura b. */
export const endplateFactor = (hEP, b) => 1 + ENDPLATE_K * Math.max(0, hEP) / Math.max(1e-6, b);

/**
 * Construye el mapa de un alerón a partir del método de vórtices.
 * @param solve  función (opts) → {CL, CDi, AR, S, e} (solveVLM de AeroLab)
 * @param p      parámetros del ala tal como los tiene el panel Ala 3D (planform, span, chord, taper, sweep, twist, naca, alpha, inverted, groundOn, height)
 * @param o.role 'front' | 'rear'
 * @param o.cd0  resistencia de perfil (coeficiente referido a S)
 * @param o.hEP  altura de las placas laterales [m]
 */
export function buildWing(solve, p, { role = 'front', cd0 = 0.025, hEP = 0, name = '' } = {}) {
  const base = { span: p.span, chord: p.chord, taper: p.taper, planform: p.planform, sweep: p.sweep, twist: p.twist, naca: p.naca, alpha: p.alpha, inverted: p.inverted, nSpan: 36, nChord: 5 };
  const ground = role === 'front' && !!p.groundOn;
  const kEP = endplateFactor(hEP, p.span);
  const one = h => {
    const r = solve({ ...base, height: h });
    return { clA: -r.CL * r.S, cdA: (r.CDi / kEP + cd0) * r.S, CL: r.CL, CDi: r.CDi, S: r.S, AR: r.AR, e: r.e };
  };
  const hDesign = ground ? p.height : null;
  let h0 = 0, n = 1, rows;
  if (ground) {
    // de 4 cm por debajo a 6 cm por encima de la altura de diseño (sin bajar de 1 cm): cubre lo que se mueve el coche
    h0 = Math.max(0.01, hDesign - 0.04);
    const h1 = hDesign + 0.06;
    n = Math.round((h1 - h0) / H_STEP) + 1;
    rows = Array.from({ length: n }, (_, i) => one(h0 + i * H_STEP));
  } else rows = [one(null)];
  const d = ground ? one(hDesign) : rows[0];
  return {
    v: 1, role, name: name || defaultName(role, p), created: new Date().toISOString(),
    geom: { ...base, groundOn: ground, height: hDesign }, S: d.S, AR: d.AR, cd0, hEP,
    hDesign, ground, h0, dh: H_STEP, n,
    clA: rows.map(r => +r.clA.toFixed(5)), cdA: rows.map(r => +r.cdA.toFixed(5)),
    design: { clA: d.clA, cdA: d.cdA, CL: d.CL, CDi: d.CDi, e: d.e },
  };
}

const es = x => (+x).toLocaleString('es-ES', { maximumFractionDigits: 3 });
const defaultName = (role, p) => `${role === 'front' ? 'Delantero' : 'Trasero'} ${p.naca} · ${es(p.span)} × ${es(p.chord)} m · α ${es(p.alpha)}°`;

/** clA y cdA del alerón a la altura h [m] (interpolación lineal, limitada a la tabla). */
export function wingAt(w, h, out = {}) {
  if (w.n <= 1 || h == null) { const i = w.n <= 1 ? 0 : Math.round((w.hDesign - w.h0) / w.dh); out.clA = w.clA[i]; out.cdA = w.cdA[i]; return out; }
  let f = (h - w.h0) / w.dh;
  if (f < 0) f = 0; else if (f > w.n - 1) f = w.n - 1;
  const i = Math.min(w.n - 2, Math.floor(f)), t = f - i;
  out.clA = w.clA[i] + t * (w.clA[i + 1] - w.clA[i]);
  out.cdA = w.cdA[i] + t * (w.cdA[i + 1] - w.cdA[i]);
  return out;
}

/** Altura del alerón delantero sobre el suelo en función de las alturas del coche (ver cabecera). */
export function frontWingHeight(w, rhF, rhR, lever, rakeNominal) {
  const k = w.pitchLever ?? lever;
  return w.hDesign + (rhF - RHF_REF) - k * ((rhR - rhF) - rakeNominal);
}

/** Comprueba que un objeto tiene la forma de un alerón exportado (lo que llega del almacenamiento no es de fiar). */
export function validWing(w) {
  return !!w && w.v === 1 && (w.role === 'front' || w.role === 'rear') && Number.isInteger(w.n) && w.n >= 1 && w.n <= 400 &&
    Array.isArray(w.clA) && Array.isArray(w.cdA) && w.clA.length === w.n && w.cdA.length === w.n &&
    w.clA.every(Number.isFinite) && w.cdA.every(Number.isFinite) && (w.n === 1 || (Number.isFinite(w.h0) && w.dh > 0 && Number.isFinite(w.hDesign)));
}

/** Alerones enviados desde AeroLab: {front, rear} (el último de cada posición). */
export function loadKit() {
  try {
    const k = JSON.parse(localStorage.getItem(KIT_KEY) || '{}');
    return { front: validWing(k.front) ? k.front : null, rear: validWing(k.rear) ? k.rear : null };
  } catch { return { front: null, rear: null }; }
}
export function saveWing(w) {
  const k = loadKit();
  k[w.role] = w;
  try { localStorage.setItem(KIT_KEY, JSON.stringify(k)); return true; } catch { return false; }
}
export function clearWing(role) {
  const k = loadKit();
  k[role] = null;
  try { localStorage.setItem(KIT_KEY, JSON.stringify(k)); } catch { /* nada */ }
}

/** Quita las posiciones vacías: sin alerones importados, el setup no lleva aeroKit (igual que antes de existir). */
export function withKit(setup, role, wing) {
  const kit = { ...(setup.aeroKit || {}) };
  if (wing) kit[role] = wing; else delete kit[role];
  const s = { ...setup };
  if (kit.front || kit.rear) s.aeroKit = kit; else delete s.aeroKit;
  return s;
}
