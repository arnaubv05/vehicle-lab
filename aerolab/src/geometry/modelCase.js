// Caso «Modelo 3D»: el corte 2D de un modelo importado (STL/OBJ de CATIA) como geometría del CFD 2D.
// El plano longitudinal (xz) lleva suelo, como un coche en pista; el horizontal (xy) es una vista en planta
// sin suelo. Los contornos dentro de otros son huecos (regla par-impar).

import { CELL } from '../lbm/d2q9.js';
import { makeMask, fillPolygonsEvenOdd, surfaceProbes, polygonArea, pointInPolygon } from './raster.js';

const WALL_Y = 0.5;
let active = null;

/** Modelo con el que se construye el caso (lo fija la interfaz al importar). */
export function setActiveModel(m) { active = m; }
export function getActiveModel() { return active; }

export const MODEL_DEFAULTS = { plane: 'xz', pos: 0, ground: 'moving', axleF: 20, axleR: 80, Lphys: 1.0 };

export function modelCase(nx, ny, p) {
  const M = active;
  const empty = { mask: makeMask(nx, ny, { bottom: 'free', top: 'free' }), bodies: [], probes: [], Lref: Math.round(0.5 * nx), ref: [0.3 * nx, ny / 2], groundY: null, info: { noModel: true }, sideNames: ['', ''] };
  if (!M || M.error) return empty;
  const plane = p.plane === 'xy' ? 'xy' : 'xz';
  const withGround = plane === 'xz' && p.ground !== 'none';
  const Lm = M.dims.length;
  // escala: el modelo ocupa ~55 % del largo del dominio y nunca más del 70 % de su altura
  const vert = plane === 'xz' ? M.dims.zMax : M.dims.width;
  const Lref = Math.max(16, Math.round(Math.min(0.55 * nx, 0.7 * (ny - 2) * Lm / Math.max(vert, 1e-6))));
  const s = Lref / Lm;
  const x0 = 0.2 * nx;
  const y0 = withGround ? WALL_Y : plane === 'xz' ? ny / 2 - (M.dims.zMin + M.dims.zMax) / 2 * s : ny / 2;
  const toCells = ([x, y]) => [x0 + x * s, y0 + y * s];
  const sec = M.section(plane, p.pos);
  const mask = makeMask(nx, ny, { bottom: withGround ? (p.ground === 'fixed' ? 'fixed' : 'moving') : 'free', top: 'free' });
  let loops = sec.loops.map(l => l.pts.map(toCells)).filter(pts => Math.abs(polygonArea(pts)) > 1);
  // anidamiento: profundidad par = contorno exterior (antihorario), impar = hueco (horario)
  loops = loops.map(pts => {
    const depth = loops.filter(q => q !== pts && pointInPolygon(pts[0], q)).length;
    const ccw = polygonArea(pts) > 0;
    return (depth % 2 === 0) === ccw ? pts : pts.slice().reverse();
  });
  const cells = fillPolygonsEvenOdd(mask, nx, ny, loops, CELL.BODY);
  const probes = [];
  loops.forEach((pts, k) => {
    probes.push(...surfaceProbes(pts, {
      spacing: 1.6, elem: Math.min(k, 3),
      meta: v => {
        const a = pts[v], b = pts[(v + 1) % pts.length];
        const tx = b[0] - a[0], ty = b[1] - a[1];
        return { side: -tx >= 0 ? 1 : -1, s: (a[0] - x0) / s / Lm };   // normal exterior (ty, −tx): hacia arriba → cara superior
      },
      flowSign: (side, tx) => Math.sign(tx) || 1,
    }));
  });
  const groundY = withGround ? WALL_Y : null;
  const ax = f => toCells([f / 100 * Lm, withGround ? 0 : (plane === 'xz' ? (M.dims.zMin + M.dims.zMax) / 2 : 0)]);
  let top = -Infinity;
  for (const pts of loops) for (const q of pts) top = Math.max(top, q[1]);
  return {
    mask, probes, Lref, groundY,
    bodies: loops.map((pts, k) => ({ pts, type: CELL.BODY, name: `contorno ${k + 1}` })),
    ref: ax(p.axleF), axles: withGround ? { front: ax(p.axleF), rear: ax(p.axleR), wb: (p.axleR - p.axleF) / 100 * Lm * s } : null,
    info: { model: true, loops: loops.length, open: sec.open, cells, scale: s, lengthM: Lm, plane, pos: p.pos, topCells: top, clearCells: withGround && loops.length ? Math.min(...loops.flatMap(pts => pts.map(q => q[1]))) - WALL_Y : null },
    sideNames: plane === 'xz' ? ['Cara superior', 'Cara inferior'] : ['Lado izquierdo', 'Lado derecho'],
    sAxis: 'x / L',
  };
}
