// Casos de simulación: geometría → máscara + sondas + longitud y punto de referencia.
import { CELL } from '../lbm/d2q9.js';
import { nacaContour } from './naca.js';
import { makeMask, fillPolygon, fillDisc, surfaceProbes, polygonArea } from './raster.js';
import { modelCase, MODEL_DEFAULTS } from './modelCase.js';

const DEG = Math.PI / 180;
const WALL_Y = 0.5; // la pared del suelo (fila 0, bounce-back a media celda) está en y = 0.5

export const CASES = {
  airfoil: { name: 'Perfil NACA', short: 'Perfil' },
  multi: { name: 'Alerón multielemento', short: 'Multielemento' },
  car: { name: 'Monoplaza (sección por el túnel)', short: 'Monoplaza' },
  cylinder: { name: 'Cilindro', short: 'Cilindro' },
  draw: { name: 'Dibujo libre', short: 'Dibujo' },
  model: { name: 'Modelo 3D (CATIA / STL)', short: 'Modelo 3D' },
};

export const DEFAULTS = {
  airfoil: { naca: '2412', alpha: 4, inverted: false, ground: 'none', hc: 0.3, Lphys: 0.5 },
  multi: { naca: '6412', flapNaca: '6412', flapChord: 0.35, flapAngle: 20, gap: 0.02, overlap: 0.01, alpha: 4, inverted: true, ground: 'moving', hc: 0.35, Lphys: 0.6 },
  car: { rideF: 30, rideR: 55, diffAngle: 8, frontWing: true, frontAngle: 4, rearWing: true, rearAngle: 8, ground: 'moving', Lphys: 5.0 },
  cylinder: { spin: 0, Lphys: 0.1 },
  draw: { Lphys: 1.0 },
  model: { ...MODEL_DEFAULTS },
};

/** Pone un contorno de perfil (coordenadas de cuerda) en el sistema de diseño (cuerda 1, LE en 0). */
function placeProfile(code, { chord = 1, x0 = 0, y0 = 0, rot = 0, n = 120 } = {}) {
  const { pts, side, xc } = nacaContour(code, n);
  const c = Math.cos(rot), s = Math.sin(rot);
  return { pts: pts.map(([x, y]) => [x0 + chord * (c * x - s * y), y0 + chord * (s * x + c * y)]), side, xc };
}

/** Distancia mínima de un punto a un polígono (por vértices y segmentos). */
function distToPoly(p, pts) {
  let d = Infinity;
  for (let k = 0; k < pts.length; k++) {
    const a = pts[k], b = pts[(k + 1) % pts.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * ex + (p[1] - a[1]) * ey) / (ex * ex + ey * ey || 1)));
    d = Math.min(d, Math.hypot(p[0] - a[0] - t * ex, p[1] - a[1] - t * ey));
  }
  return d;
}

/**
 * Elementos de un ala (simple o multielemento) en el sistema de diseño: cuerda principal 1,
 * borde de ataque en el origen, sustentación hacia +y.
 */
function wingElements(p) {
  const els = [{ ...placeProfile(p.naca), type: CELL.BODY, name: 'principal' }];
  let cref = 1, gapReal = null;
  if (p.flapChord) {
    const cf = p.flapChord, dRot = -p.flapAngle * DEG;
    const te = [1, 0];
    // Busca el desplazamiento vertical que da el gap pedido (distancia mínima TE principal → flap).
    const build = d => placeProfile(p.flapNaca, { chord: cf, x0: 1 - p.overlap, y0: -d, rot: dRot });
    let lo = -0.05, hi = 0.4;
    for (let it = 0; it < 50; it++) {
      const mid = 0.5 * (lo + hi);
      const fl = build(mid);
      // el flap debe quedar por debajo del borde de salida principal
      const dist = distToPoly(te, fl.pts);
      if (dist < p.gap) lo = mid; else hi = mid;
    }
    const flap = build(hi);
    gapReal = distToPoly(te, flap.pts);
    els.push({ ...flap, type: CELL.BODY2, name: 'flap' });
    cref = Math.max(...flap.pts.map(q => q[0])) - 0;
  }
  return { els, cref, gapReal };
}

/** Transforma los elementos (invertir, girar α respecto a c/4, escalar, trasladar) y orienta antihorario. */
function placeWing(els, { inverted, alpha, scale, tx, ty }) {
  const pivot = [0.25, 0];
  const rot = (inverted ? 1 : -1) * alpha * DEG;
  const c = Math.cos(rot), s = Math.sin(rot);
  const tf = ([x, y]) => {
    const X = x - pivot[0], Y = (inverted ? -y : y) - pivot[1];
    return [(c * X - s * Y + pivot[0]) * scale + tx, (s * X + c * Y + pivot[1]) * scale + ty];
  };
  const out = els.map(e => {
    let pts = e.pts.map(tf), side = e.side.slice(), xc = e.xc.slice();
    if (inverted) { pts.reverse(); side.reverse(); xc.reverse(); }
    return { ...e, pts, side, xc };
  });
  const le = tf([0, 0]), te = tf([1, 0]);
  return { els: out, ref: tf(pivot), chordDir: [(te[0] - le[0]) / scale, (te[1] - le[1]) / scale] };
}

function wingCase(nx, ny, p, multi) {
  const ground = p.ground || 'none';
  const { els, cref, gapReal } = wingElements(multi ? p : { naca: p.naca });
  const Lref = Math.round((multi ? 0.18 : 0.16) * nx);
  const scale = Lref / cref;
  // posición: LE a 0.28·nx; vertical centrado o a altura h sobre el suelo
  let placed = placeWing(els, { inverted: p.inverted, alpha: p.alpha, scale, tx: 0.28 * nx, ty: 0 });
  let minY = Infinity, maxY = -Infinity;
  for (const e of placed.els) for (const q of e.pts) { minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]); }
  const dy = ground === 'none' ? ny / 2 - 0.5 * (minY + maxY) + 0.37 : WALL_Y + p.hc * Lref - minY;
  placed = placeWing(els, { inverted: p.inverted, alpha: p.alpha, scale, tx: 0.28 * nx, ty: dy });
  const mask = makeMask(nx, ny, { bottom: ground === 'none' ? 'free' : ground, top: 'free' });
  const probes = [];
  placed.els.forEach((e, k) => {
    fillPolygon(mask, nx, ny, e.pts, e.type);
    const cd = placed.chordDir;
    probes.push(...surfaceProbes(e.pts, {
      spacing: 1.6, elem: k,
      meta: v => ({ side: e.side[v], s: e.xc[v] * (k === 0 ? 1 : p.flapChord) + (k === 0 ? 0 : 1 - p.overlap) }),
      flowSign: (side, tx, ty) => Math.sign(tx * cd[0] + ty * cd[1]) || 1,
    }));
  });
  for (const pr of probes) pr.s /= cref;
  return {
    mask, bodies: placed.els.map(e => ({ pts: e.pts, type: e.type, name: e.name })), probes,
    Lref, ref: placed.ref, groundY: ground === 'none' ? null : WALL_Y,
    info: { cref, gapReal, gapCells: gapReal != null ? gapReal * scale : null, hCells: ground === 'none' ? null : p.hc * Lref, chordCells: scale },
    sideNames: ['Cara de succión', 'Cara de presión'],
  };
}

/**
 * Sección longitudinal de un monoplaza de efecto suelo por el túnel Venturi del fondo (a ~0.35 m del eje,
 * fuera del morro y de las ruedas): entrada del túnel, garganta, difusor y pontón. Medidas en m.
 * rideF/rideR son las alturas del fondo (tablón) delante y detrás; la garganta queda 70 mm por encima.
 */
export const CAR = { x0: 1.50, xThroat0: 2.70, xThroat1: 3.30, xEnd: 4.45, throat: 0.07, inlet: 0.30 };
export function carProfile(p) {
  const hF = p.rideF / 1000, hR = p.rideR / 1000;
  const { x0, xThroat0, xThroat1, xEnd, throat, inlet } = CAR;
  const ride = x => hF + (hR - hF) * (x - x0) / (xEnd - x0);
  const tanD = Math.tan(p.diffAngle * DEG);
  const roof = x => {
    if (x < 1.6) return inlet;
    if (x < xThroat0) return throat + (inlet - throat) * 0.5 * (1 + Math.cos(Math.PI * (x - 1.6) / (xThroat0 - 1.6)));
    if (x < xThroat1) return throat;
    return Math.min(0.42, throat + (x - xThroat1) * tanD);
  };
  const exitY = roof(xEnd);
  const bottom = [[1.50, 0.37], [1.53, 0.325], [1.60, inlet]];
  for (let x = 1.7; x < xEnd - 1e-9; x += 0.1) bottom.push([x, roof(x)]);
  bottom.push([xEnd, exitY]);
  // cara superior casi plana (el pontón trabaja como un ala invertida: toda la curvatura está abajo)
  const topY = x => Math.max(roof(x) + 0.03, 0.47 - 0.05 * (x - 1.7) / (xEnd - 1.7));
  const top = [[xEnd, exitY + 0.025]];
  for (let x = 4.3; x > 1.75; x -= 0.25) top.push([x, topY(x)]);
  top.push([1.68, 0.465], [1.58, 0.45], [1.52, 0.43], [1.50, 0.40]);
  const pts = [], side = [];
  for (const q of bottom) { pts.push([q[0], q[1] + ride(q[0])]); side.push(-1); }
  for (const q of top) { pts.push([q[0], q[1] + ride(q[0])]); side.push(1); }
  return { pts, side, exitY: exitY + ride(xEnd), throatH: throat + ride(3.0), hF, hR, ride };
}

function carCase(nx, ny, p) {
  const Lcar = 5.0;
  const Lref = Math.round(0.62 * nx);
  const s = Lref / Lcar;
  const x0 = 0.14 * nx;
  const toCells = ([x, y]) => [x0 + x * s, WALL_Y + y * s];
  const mask = makeMask(nx, ny, { bottom: p.ground === 'fixed' ? 'fixed' : 'moving', top: 'free' });
  const prof = carProfile(p);
  const body = prof.pts.map(toCells);
  const bodies = [{ pts: body, type: CELL.BODY, name: 'pontón y suelo' }];
  const probes = [];
  fillPolygon(mask, nx, ny, body, CELL.BODY);
  probes.push(...surfaceProbes(body, {
    spacing: 1.6, elem: 0,
    meta: v => ({ side: prof.side[v], s: prof.pts[v][0] / Lcar }),
    flowSign: (side, tx) => Math.sign(tx) || 1,
  }));
  const wing = (code, chord, xLE, yLow, angle, elem, type, name) => {
    // ala invertida: girar α (borde de ataque hacia abajo) respecto a c/4
    const prof2 = nacaContour(code, 80);
    const rot = angle * DEG, c = Math.cos(rot), sn = Math.sin(rot);
    let pts = prof2.pts.map(([x, y]) => { const X = x - 0.25, Y = -y; return [0.25 + c * X - sn * Y, c * Y + sn * X]; });
    pts = pts.map(([x, y]) => [xLE + x * chord, y * chord]).reverse();
    const side = prof2.side.slice().reverse(), xc = prof2.xc.slice().reverse();
    const minY = Math.min(...pts.map(q => q[1]));
    pts = pts.map(([x, y]) => toCells([x, y - minY + yLow]));
    fillPolygon(mask, nx, ny, pts, type);
    bodies.push({ pts, type, name });
    probes.push(...surfaceProbes(pts, { spacing: 1.6, elem, meta: v => ({ side: side[v], s: (xLE + xc[v] * chord) / Lcar }), flowSign: (sd, tx) => Math.sign(tx) || 1 }));
  };
  if (p.frontWing) wing('6412', 0.55, -0.45, 0.08, p.frontAngle, 1, CELL.BODY, 'alerón delantero');
  if (p.rearWing) wing('6412', 0.60, 4.30, 0.82, p.rearAngle, 2, CELL.BODY2, 'alerón trasero');
  return {
    mask, bodies, probes, Lref, ref: toCells([0.9, 0]), groundY: WALL_Y,
    axles: { front: toCells([0.9, 0]), rear: toCells([4.0, 0]), wb: 3.1 * s },
    info: { scale: s, hFCells: prof.hF * s, hRCells: prof.hR * s, throatCells: prof.throatH * s, throatMm: prof.throatH * 1000, exitY: prof.exitY },
    sideNames: ['Cara superior', 'Cara inferior (túnel)'],
  };
}

function cylinderCase(nx, ny, p) {
  const D = Math.round(nx / 24);
  const R = D / 2;
  const cx = Math.round(0.2 * nx), cy = ny / 2 + 0.27; // leve asimetría para disparar el desprendimiento
  const mask = makeMask(nx, ny, { bottom: 'free', top: 'free' });
  const spin = p.spin || 0;
  fillDisc(mask, nx, ny, cx, cy, R, CELL.BODY, spin ? (i, j) => [-spin * (j - cy) / R, spin * (i - cx) / R] : null);
  const n = 160, pts = [];
  for (let k = 0; k < n; k++) { const a = Math.PI + 2 * Math.PI * k / n; pts.push([cx + R * Math.cos(a), cy + R * Math.sin(a)]); }
  // antihorario desde el punto de remanso delantero: a = π → baja por el intradós...
  const probes = surfaceProbes(pts, {
    spacing: 1.2,
    meta: v => { const a = 2 * Math.PI * v / n; const th = a <= Math.PI ? a : 2 * Math.PI - a; return { side: a <= Math.PI ? -1 : 1, s: th * 180 / Math.PI }; },
    flowSign: (side, tx) => Math.sign(tx) || 1,
  });
  return {
    mask, bodies: [{ pts, type: CELL.BODY, name: 'cilindro' }], probes, Lref: D, ref: [cx, cy], groundY: null,
    info: { D, spin }, sideNames: ['Mitad superior', 'Mitad inferior'], sAxis: 'θ (°)',
  };
}

function drawCase(nx, ny) {
  const mask = makeMask(nx, ny, { bottom: 'free', top: 'free' });
  return { mask, bodies: [], probes: [], Lref: Math.round(ny / 8), ref: [nx * 0.3, ny / 2], groundY: null, info: {}, sideNames: ['', ''], drawable: true };
}

export function buildCase(kind, nx, ny, params) {
  const p = { ...DEFAULTS[kind], ...params };
  let c;
  if (kind === 'airfoil') c = wingCase(nx, ny, p, false);
  else if (kind === 'multi') c = wingCase(nx, ny, p, true);
  else if (kind === 'car') c = carCase(nx, ny, p);
  else if (kind === 'cylinder') c = cylinderCase(nx, ny, p);
  else if (kind === 'model') c = modelCase(nx, ny, p);
  else c = drawCase(nx, ny);
  c.kind = kind; c.params = p; c.nx = nx; c.ny = ny;
  c.sAxis = c.sAxis || (kind === 'car' ? 'x / L' : 'x / c');
  c.area = c.bodies.reduce((a, b) => a + Math.abs(polygonArea(b.pts)), 0);
  return c;
}

/** Recalcula la longitud de referencia del dibujo libre: altura frontal de lo pintado. */
export function drawnExtent(mask, nx, ny) {
  let y0 = Infinity, y1 = -Infinity, x0 = Infinity, x1 = -Infinity, n = 0;
  for (let j = 1; j < ny - 1; j++) for (let i = 1; i < nx - 1; i++) {
    const t = mask[4 * (j * nx + i)];
    if (t === CELL.BODY) { n++; y0 = Math.min(y0, j); y1 = Math.max(y1, j); x0 = Math.min(x0, i); x1 = Math.max(x1, i); }
  }
  return n ? { n, h: y1 - y0 + 1, w: x1 - x0 + 1, cx: 0.5 * (x0 + x1), cy: 0.5 * (y0 + y1) } : null;
}
