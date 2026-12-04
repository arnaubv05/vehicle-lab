// Huella del coche en planta y comprobación de límites de pista.
// La regla es la MISMA que usa la simulación (simulation.js): cada rueda está «en pista» si su punto de
// contacto (centro de la rueda en planta) cae sobre asfalto o piano; la vuelta se invalida cuando las
// cuatro ruedas están fuera. La silueta del editor usa el rumbo de la trazada (sin el pequeño ángulo de
// deriva β que tiene el coche real en curva).

import { SURF } from '../track/track.js';

export const TYRE_W = [0.30, 0.30, 0.40, 0.40];   // anchura de neumático [m] (FL, FR, RL, RR)
export const TYRE_D = [0.66, 0.66, 0.68, 0.68];   // diámetro [m]

/** Posiciones de las ruedas respecto al CdG (x adelante, y izquierda) y contorno de la carrocería. */
export function footprint(p) {
  const wheels = [
    { x: p.a, y: p.tf / 2 }, { x: p.a, y: -p.tf / 2 }, { x: -p.b, y: p.tr / 2 }, { x: -p.b, y: -p.tr / 2 },
  ].map((w, i) => ({ ...w, w: TYRE_W[i], d: TYRE_D[i] }));
  // piezas de la carrocería en planta: [xmin, xmax, semiancho] (coherente con el modelo 3D de scene.js)
  const parts = [
    { name: 'alerón delantero', x0: p.a + 0.67, x1: p.a + 1.12, hw: 0.95 },
    { name: 'morro', x0: 1.15, x1: p.a + 1.05, hw: 0.17 },
    { name: 'monocasco', x0: -1.0, x1: 1.4, hw: 0.31 },
    { name: 'pontones', x0: -1.0, x1: 0.5, hw: 0.76 },
    { name: 'fondo', x0: -2.05, x1: 1.35, hw: 0.70 },
    { name: 'alerón trasero', x0: -p.b - 0.9, x1: -p.b - 0.4, hw: 0.51 },
  ];
  const front = p.a + 1.12, rear = -p.b - 0.94;
  const halfWidth = Math.max(...wheels.map(w => Math.abs(w.y) + w.w / 2), 0.95);
  return { wheels, parts, front, rear, length: front - rear, width: 2 * halfWidth, halfWidth };
}

/**
 * Estado de cada rueda con el coche en (x, y) y rumbo psi.
 * @returns { wheels: [{X, Y, s, n, type, onTrack, margin}], allOut, anyOff, anyKerb, minMargin, hint }
 *   margin = distancia del borde exterior del neumático al borde del asfalto [m] (> 0 dentro)
 */
export function checkFootprint(track, fp, x, y, psi, hint = -1, out = {}) {
  const c = Math.cos(psi), s = Math.sin(psi), hw = track.halfWidth;
  const pr = {}, surf = {};
  out.wheels = out.wheels || [{}, {}, {}, {}];
  let allOut = true, anyOff = false, anyKerb = false, minMargin = Infinity, h = hint;
  for (let i = 0; i < 4; i++) {
    const w = fp.wheels[i];
    const X = x + w.x * c - w.y * s, Y = y + w.x * s + w.y * c;
    track.project(X, Y, h, pr);
    h = pr.i;
    track.surfaceAt(pr.s, pr.n, surf);
    const margin = hw - (Math.abs(pr.n) + w.w / 2);
    const o = out.wheels[i];
    o.X = X; o.Y = Y; o.s = pr.s; o.n = pr.n; o.type = surf.type; o.onTrack = surf.onTrack; o.margin = margin;
    if (surf.onTrack) allOut = false; else anyOff = true;
    if (surf.type === SURF.KERB) anyKerb = true;
    minMargin = Math.min(minMargin, margin);
  }
  out.allOut = allOut; out.anyOff = anyOff; out.anyKerb = anyKerb; out.minMargin = minMargin; out.hint = h;
  return out;
}

/**
 * Estado a lo largo de toda la trazada: 0 = las 4 ruedas sobre asfalto, 1 = alguna sobre piano,
 * 2 = alguna fuera (hierba), 3 = las 4 fuera (vuelta inválida).
 */
export function lineFootprint(track, line, fp) {
  const N = line.N, status = new Uint8Array(N), margin = new Float32Array(N);
  let hint = -1;
  const o = {};
  for (let i = 0; i < N; i++) {
    checkFootprint(track, fp, line.x[i], line.y[i], line.heading[i], hint, o);
    hint = o.hint;
    status[i] = o.allOut ? 3 : o.anyOff ? 2 : o.anyKerb ? 1 : 0;
    margin[i] = o.minMargin;
  }
  // tramos con las 4 ruedas fuera (cada uno invalidaría la vuelta)
  let invalidRuns = 0, offRuns = 0;
  for (let i = 0; i < N; i++) {
    const p = status[(i - 1 + N) % N];
    if (status[i] === 3 && p !== 3) invalidRuns++;
    if (status[i] >= 2 && p < 2) offRuns++;
  }
  return { status, margin, invalidRuns, offRuns };
}
