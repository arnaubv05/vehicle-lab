// Voxelizado: del modelo de triángulos (metros, ejes del túnel) a celdas sólidas de la malla 3D.
// Para cada columna (y, z) se lanza un rayo en x y se cuentan los cruces con la superficie (regla par-impar).
// Los triángulos se reparten antes por columnas para que cueste poco incluso con mallas de millones de caras.

import { FLAG } from '../lbm3d/d3q19.js';

/**
 * Dominio del túnel 3D alrededor del modelo.
 * @param cellsPerL celdas a lo largo del modelo
 * @param sym       media maqueta (plano de simetría en y = 0)
 */
export function domainFor(model, { cellsPerL = 80, sym = true } = {}) {
  const d = model.dims, L = d.length, dx = L / cellsPerL;
  const up = 0.8 * L, down = 1.8 * L;                                    // aire libre delante y estela detrás
  const side = Math.max(1.4 * d.width, 0.5 * L), top = Math.max(1.8 * d.height, 0.5 * L);   // bloqueo ≈ 7–9 % para un coche
  const nx = Math.ceil((up + L + down) / dx);
  const halfW = d.width / 2 + side;
  const ny = Math.ceil((sym ? halfW : 2 * halfW) / dx);
  const nz = Math.ceil((d.zMax + top) / dx);
  return { nx, ny, nz, dx, x0: -up, y0: sym ? 0 : -halfW, z0: 0, sym, cellsPerL, N: nx * ny * nz };
}

/**
 * Marca las celdas sólidas. Devuelve { flags (Uint32Array), solid, frontal (celdas² proyectadas en yz, del
 * dominio simulado), xFront, xRear (celdas) }. x = 0 entrada, x = nx−1 salida.
 */
export function voxelize(model, dom) {
  const { nx, ny, nz, dx, x0, y0, z0 } = dom;
  const N = nx * ny * nz, flags = new Uint32Array(N);
  const t = model.tris, nt = t.length / 9;
  // reparto de triángulos por columnas (y, z)
  const cols = new Array(ny * nz);
  const jit = 1e-4;                                                       // evita rayos que pasen justo por una arista
  for (let k = 0; k < nt; k++) {
    const o = 9 * k;
    let ymin = Infinity, ymax = -Infinity, zmin = Infinity, zmax = -Infinity;
    for (let v = 0; v < 3; v++) { const y = t[o + 3 * v + 1], z = t[o + 3 * v + 2]; ymin = Math.min(ymin, y); ymax = Math.max(ymax, y); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
    const j0 = Math.max(0, Math.floor((ymin - y0) / dx - 0.5)), j1 = Math.min(ny - 1, Math.ceil((ymax - y0) / dx - 0.5));
    const q0 = Math.max(0, Math.floor((zmin - z0) / dx - 0.5)), q1 = Math.min(nz - 1, Math.ceil((zmax - z0) / dx - 0.5));
    for (let q = q0; q <= q1; q++) for (let j = j0; j <= j1; j++) (cols[j + ny * q] ||= []).push(k);
  }
  let solid = 0, frontal = 0, xFront = Infinity, xRear = -Infinity;
  const hits = [];
  for (let q = 0; q < nz; q++) for (let j = 0; j < ny; j++) {
    const list = cols[j + ny * q];
    if (!list) continue;
    const py = y0 + (j + 0.5 + jit) * dx, pz = z0 + (q + 0.5 + 0.7 * jit) * dx;
    hits.length = 0;
    for (const k of list) {
      const o = 9 * k;
      const ay = t[o + 1], az = t[o + 2], by = t[o + 4], bz = t[o + 5], cy = t[o + 7], cz = t[o + 8];
      const den = (bz - cz) * (ay - cy) + (cy - by) * (az - cz);
      if (Math.abs(den) < 1e-18) continue;
      const a = ((bz - cz) * (py - cy) + (cy - by) * (pz - cz)) / den, b = ((cz - az) * (py - cy) + (ay - cy) * (pz - cz)) / den, c = 1 - a - b;
      if (a < 0 || b < 0 || c < 0) continue;
      hits.push(a * t[o] + b * t[o + 3] + c * t[o + 6]);
    }
    if (hits.length < 2) continue;
    hits.sort((u, v) => u - v);
    let any = false;
    for (let h = 0; h + 1 < hits.length; h += 2) {
      const i0 = Math.max(1, Math.ceil((hits[h] - x0) / dx - 0.5)), i1 = Math.min(nx - 2, Math.floor((hits[h + 1] - x0) / dx - 0.5));
      for (let i = i0; i <= i1; i++) { flags[i + nx * (j + ny * q)] = FLAG.SOLID; solid++; any = true; xFront = Math.min(xFront, i); xRear = Math.max(xRear, i); }
    }
    if (any) frontal++;
  }
  for (let q = 0; q < nz; q++) for (let j = 0; j < ny; j++) { flags[nx * (j + ny * q)] = FLAG.INLET; flags[nx - 1 + nx * (j + ny * q)] = FLAG.OUTLET; }
  return { flags, solid, frontal, xFront, xRear };
}
