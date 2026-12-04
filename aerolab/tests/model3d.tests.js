// Tests de las funciones añadidas: importación de modelos 3D (STL/OBJ), cortes 2D, voxelizado, solver 3D
// de referencia (CPU) y análisis en palabras sencillas. Mismo formato que cfd.tests.js.

import { parseMesh, meshStats } from '../src/geometry/meshio.js';
import { Model3D, ahmedBody } from '../src/geometry/model3d.js';
import { setActiveModel } from '../src/geometry/modelCase.js';
import { buildCase } from '../src/geometry/shapes.js';
import { CELL } from '../src/lbm/d2q9.js';
import { domainFor, voxelize } from '../src/geometry/voxelize.js';
import { Q, CX, CY, CZ, W, OPP, MX, MY, MZ, FLAG, GROUND, feq3 } from '../src/lbm3d/d3q19.js';
import { LBM3DCPU } from '../src/lbm3d/cpu3d.js';
import { describeChange } from '../src/ui/plainAnalysis.js';

function result(name, ok, measured, expected, note = '') { return { name, ok: !!ok, measured, expected, note }; }

/** STL binario a partir de una sopa de triángulos (para probar el lector como si viniera de CATIA). */
function stlBinary(tris) {
  const n = tris.length / 9, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let i = 0; i < n; i++) for (let k = 0; k < 9; k++) dv.setFloat32(84 + 50 * i + 12 + 4 * k, tris[9 * i + k], true);
  return buf;
}

/** erfc (Abramowitz y Stegun 7.1.26, error < 1,5·10⁻⁷). */
function erfc(x) {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
  return x >= 0 ? y : 2 - y;
}

export const TESTS_3D = [
  {
    name: 'Importar STL: binario y ASCII dan la misma malla',
    run() {
      const m = ahmedBody(25), t = m.tris, n = t.length / 9;
      const bin = parseMesh(stlBinary(t), 'pieza.stl');
      let txt = 'solid pieza\n';
      for (let i = 0; i < n; i++) { txt += 'facet normal 0 0 0\nouter loop\n'; for (let v = 0; v < 3; v++) txt += `vertex ${t[9 * i + 3 * v]} ${t[9 * i + 3 * v + 1]} ${t[9 * i + 3 * v + 2]}\n`; txt += 'endloop\nendfacet\n'; }
      txt += 'endsolid pieza\n';
      const asc = parseMesh(new TextEncoder().encode(txt).buffer, 'pieza.stl');
      let d = 0; for (let i = 0; i < t.length; i++) d = Math.max(d, Math.abs(bin.tris[i] - t[i]), Math.abs(asc.tris[i] - t[i]));
      let refused = '';
      try { parseMesh(new ArrayBuffer(100), 'coche.CATPart'); } catch (e) { refused = 'rechazado con aviso'; }
      return result(this.name, d < 1e-4 && bin.format === 'STL binario' && asc.format === 'STL ASCII' && refused, `${n} triángulos, diferencia máx ${d.toExponential(1)}; .CATPart ${refused}`, 'idénticas; .CATPart → pedir STL');
    },
  },
  {
    name: 'Cuerpo de Ahmed: malla cerrada, medidas y área frontal',
    run() {
      const M = new Model3D(ahmedBody(25), 'Ahmed', { ride: 50 });
      const st = M.stats, d = M.dims, A = M.frontalArea();
      const ok = st.watertight && Math.abs(d.length - 1.044) < 1e-6 && Math.abs(d.width - 0.389) < 1e-6 && Math.abs(d.height - 0.288) < 1e-6 && Math.abs(A - 0.112) / 0.112 < 0.01;
      return result(this.name, ok, `${st.open} bordes abiertos; ${d.length.toFixed(3)}×${d.width.toFixed(3)}×${d.height.toFixed(3)} m; A = ${A.toFixed(4)} m²`,
        '0 bordes; 1,044×0,389×0,288 m; A = 0,112 m² (Ahmed et al., 1984)');
    },
  },
  {
    name: 'Orientación y unidades: CATIA (mm, X hacia atrás, Z arriba) → ejes del túnel',
    run() {
      // la misma pieza girada y en metros debe acabar igual en el túnel
      const a = ahmedBody(25), b = { ...a, tris: new Float32Array(a.tris.length) };
      for (let i = 0; i < a.tris.length; i += 3) { b.tris[i] = a.tris[i + 2] / 1000; b.tris[i + 1] = -a.tris[i] / 1000; b.tris[i + 2] = a.tris[i + 1] / 1000; }   // morro → +Y, arriba → +X, en m
      const A = new Model3D(a, 'a', { ride: 50 }), B = new Model3D(b, 'b', { units: 'm', nose: '+Y', up: '+X', ride: 50 });
      let d = 0; const bbA = A.dims, bbB = B.dims;
      for (const k of ['length', 'width', 'height', 'zMin']) d = Math.max(d, Math.abs(bbA[k] - bbB[k]));
      const sA = A.section('xz', 0.1).loops, sB = B.section('xz', 0.1).loops;
      const auto = new Model3D(a, 'auto');
      return result(this.name, d < 1e-5 && sA.length === sB.length && auto.units === 'mm' && auto.nose === '-X' && auto.up === '+Z',
        `diferencia de medidas ${d.toExponential(1)} m; detección automática: ${auto.units}, morro ${auto.nose}, arriba ${auto.up}`, 'iguales; mm, −X, +Z');
    },
  },
  {
    name: 'Corte 2D del modelo: contorno cerrado y área correcta',
    run() {
      const M = new Model3D(ahmedBody(25), 'Ahmed', { ride: 50 });
      const sec = M.section('xz', 0.1);
      const loop = sec.loops[0].pts;
      let a = 0; for (let k = 0; k < loop.length; k++) { const p = loop[k], q = loop[(k + 1) % loop.length]; a += p[0] * q[1] - q[0] * p[1]; }
      a = Math.abs(a / 2);
      // área exacta del perfil lateral: rectángulo − redondeos (R = 0,1) − cuña de la luneta
      const R = 0.1, phi = 25 * Math.PI / 180, Ls = 0.222;
      const exact = 1.044 * 0.288 - 2 * (R * R - Math.PI * R * R / 4) - 0.5 * (Ls * Math.cos(phi)) * (Ls * Math.sin(phi));
      return result(this.name, sec.loops.length === 1 && sec.open === 0 && Math.abs(a - exact) / exact < 0.01, `${sec.loops.length} contorno, ${sec.open} abiertos, área ${a.toFixed(5)} m²`, `1 contorno cerrado, ${exact.toFixed(5)} m² (±1 %)`);
    },
  },
  {
    name: 'Caso 2D del modelo: celdas sólidas = área del corte',
    run() {
      const M = new Model3D(ahmedBody(25), 'Ahmed', { ride: 50 });
      setActiveModel(M);
      const c = buildCase('model', 512, 256, { plane: 'xz', pos: 0.1, ground: 'moving', axleF: 20, axleR: 80 });
      let cells = 0; for (let k = 0; k < c.nx * c.ny; k++) if (c.mask[4 * k] === CELL.BODY) cells++;
      const s = c.info.scale;
      const sec = M.section('xz', 0.1).loops[0].pts;
      let a = 0; for (let k = 0; k < sec.length; k++) { const p = sec[k], q = sec[(k + 1) % sec.length]; a += p[0] * q[1] - q[0] * p[1]; }
      const exp = Math.abs(a / 2) * s * s;
      const gap = c.info.clearCells / s * 1000;
      setActiveModel(null);
      return result(this.name, Math.abs(cells - exp) / exp < 0.02 && Math.abs(gap - 50) < 1.5 && c.probes.length > 100, `${cells} celdas (esperadas ${exp.toFixed(0)}); hueco al suelo ${gap.toFixed(1)} mm; ${c.probes.length} sondas`, '±2 %; 50 mm');
    },
  },
  {
    name: 'Voxelizado 3D: volumen y área frontal del cuerpo de Ahmed',
    run() {
      const M = new Model3D(ahmedBody(25), 'Ahmed', { ride: 50 });
      const dom = domainFor(M, { cellsPerL: 96, sym: true });
      const v = voxelize(M, dom);
      const vol = 2 * v.solid * dom.dx ** 3, A = 2 * v.frontal * dom.dx ** 2;
      const Vex = M.stats.volume * 1e-9, Aex = M.frontalArea();
      return result(this.name, Math.abs(vol - Vex) / Vex < 0.04 && Math.abs(A - Aex) / Aex < 0.05,
        `V = ${(vol * 1000).toFixed(1)} L, A = ${A.toFixed(4)} m² con ${dom.cellsPerL} celdas a lo largo (media maqueta, ${(dom.N / 1e6).toFixed(2)} M celdas)`, `V = ${(Vex * 1000).toFixed(1)} L (±4 %), A = ${Aex.toFixed(4)} m² (±5 %): la diferencia es el escalonado de la malla`);
    },
  },
  {
    name: 'D3Q19: momentos del equilibrio y tablas de reflexión',
    run() {
      const rho = 1.02, u = [0.06, -0.03, 0.02];
      let e = 0;
      const m = [0, 0, 0, 0], P = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (let q = 0; q < Q; q++) {
        const f = feq3(q, rho, ...u), c = [CX[q], CY[q], CZ[q]];
        m[0] += f; for (let a = 0; a < 3; a++) { m[a + 1] += c[a] * f; for (let b = 0; b < 3; b++) P[a][b] += c[a] * c[b] * f; }
      }
      e = Math.max(Math.abs(m[0] - rho), ...[0, 1, 2].map(a => Math.abs(m[a + 1] - rho * u[a])));
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) e = Math.max(e, Math.abs(P[a][b] - rho * (u[a] * u[b] + (a === b ? 1 / 3 : 0))));
      const tab = OPP.every((o, q) => CX[o] === -CX[q] && CY[o] === -CY[q] && CZ[o] === -CZ[q]) && MX.every((o, q) => CX[o] === -CX[q]) && MY.every((o, q) => CY[o] === -CY[q] && CX[o] === CX[q]) && MZ.every((o, q) => CZ[o] === -CZ[q] && CY[o] === CY[q]);
      return result(this.name, e < 1e-14 && tab && Math.abs(W.reduce((s, w) => s + w, 0) - 1) < 1e-15, `error máx ${e.toExponential(1)}; tablas ${tab ? 'correctas' : 'mal'}`, 'Σf = ρ, Σcf = ρu, Σccf = ρ(uu + I/3)');
    },
  },
  {
    name: '3D: conservación de masa (caja cerrada con obstáculo, suelo y LES)',
    run() {
      const nx = 24, ny = 12, nz = 14, s = new LBM3DCPU(nx, ny, nz, { tau0: 0.55, cs: 0.12, groundMode: GROUND.FIXED });
      for (let z = 3; z < 7; z++) for (let y = 0; y < 4; y++) for (let x = 8; x < 13; x++) s.flags[s.idx(x, y, z)] = FLAG.SOLID;
      s.init(0.06);
      const m0 = s.mass();
      s.step(150);
      const dm = Math.abs(s.mass() - m0) / m0;
      return result(this.name, dm < 1e-11, `Δm/m = ${dm.toExponential(1)}`, '< 1e-11 (exacta salvo redondeo)');
    },
  },
  {
    name: '3D: suelo móvil arrastra el aire (problema de Stokes, solución erfc)',
    run() {
      const nz = 48, tau = 0.8, nu = (tau - 0.5) / 3, U = 0.05, T = 400;
      const s = new LBM3DCPU(4, 4, nz, { tau0: tau, groundMode: GROUND.MOVING, uGround: U, periodicX: true, groundDamp: 0 });   // τ = 0,8 es estable sin capa amortiguadora
      s.init(0);
      s.step(T);
      let err = 0;
      for (let z = 0; z < 24; z++) {
        const zc = z + 0.5, ex = U * erfc(zc / (2 * Math.sqrt(nu * T)));
        err = Math.max(err, Math.abs(s.macro(1, 1, z)[1] - ex) / U);
      }
      return result(this.name, err < 0.02, `error máx ${(100 * err).toFixed(2)} % de U`, '< 2 % (rebote con pared móvil + viscosidad ν = (τ − ½)/3)');
    },
  },
  {
    name: '3D: el plano de simetría equivale a la maqueta completa',
    run() {
      // obstáculo centrado en y: media maqueta (simetría en y = 0) frente a maqueta completa
      const nx = 28, nz = 12, half = 8;
      const mk = (ny, y0) => {
        const s = new LBM3DCPU(nx, ny, nz, { tau0: 0.6, uIn: 0.05, groundMode: GROUND.MOVING, uGround: 0.05 });
        for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) { s.flags[s.idx(0, y, z)] = FLAG.INLET; s.flags[s.idx(nx - 1, y, z)] = FLAG.OUTLET; }
        for (let z = 1; z < 5; z++) for (let y = 0; y < ny; y++) for (let x = 8; x < 12; x++) if (Math.abs(y - y0 + 0.5) < 3) s.flags[s.idx(x, y, z)] = FLAG.SOLID;
        s.init(0.05); s.step(120, true); return s;
      };
      const full = mk(2 * half, half), sym = mk(half, 0);
      const Ff = full.force(), Fs = sym.force();
      const e = Math.max(Math.abs(Ff[0] - 2 * Fs[0]) / Math.abs(Ff[0]), Math.abs(Ff[2] - 2 * Fs[2]) / Math.max(Math.abs(Ff[2]), 1e-9));
      return result(this.name, e < 1e-6, `Fx completa ${Ff[0].toFixed(5)} vs 2× media ${(2 * Fs[0]).toFixed(5)} (dif. ${e.toExponential(1)})`, 'iguales (salvo redondeo)');
    },
  },
  {
    name: 'Análisis sencillo: detecta la mejora, la causa y lo que no cuadra',
    run() {
      const base = { kind: 'car', params: { rideF: 30 }, flow: { U: 40 }, res: { cl: -1.0, cd: 0.2, balance: 0.4, sep: NaN, St: NaN, cpMin: -2 }, clStd: 0.01, lp: { q: 963, Lphys: 5, RePhys: 1e7, ReSim: 1e4 } };
      const better = { ...base, params: { rideF: 20 }, res: { ...base.res, cl: -1.2, cd: 0.205 } };
      const worse = { ...base, params: { rideF: 10 }, res: { ...base.res, cl: -0.8, cd: 0.21 } };
      const noise = { ...base, params: { rideF: 29 }, res: { ...base.res, cl: -1.004 } };
      const t1 = describeChange(base, better, ['rideF']), t2 = describeChange(base, worse, ['rideF']), t3 = describeChange(base, noise, ['rideF']);
      const ok = /carga sube \+20 %/.test(t1) && /efecto Venturi/.test(t1) && !/Ojo/.test(t1) && /Ojo/.test(t2) && /punto óptimo/.test(t2) && /apenas cambia/.test(t3);
      return result(this.name, ok, ok ? 'mejora +20 %, aviso de punto óptimo, cambio dentro del ruido' : 'texto inesperado', 'las tres situaciones bien explicadas',
        ok ? '' : [t1, t2, t3].map(t => t.replace(/<[^>]+>/g, '')).join(' | '));
    },
  },
];
