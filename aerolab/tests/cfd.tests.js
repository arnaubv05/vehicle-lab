// Tests de validación del solver (CPU) y de los modelos auxiliares. Se ejecutan en Node
// (tests/run-node.mjs) y en el navegador (tests.html).
import { CX, CY, W, CELL } from '../src/lbm/d2q9.js';
import { LBMCPU, feq } from '../src/lbm/cpu.js';
import { latticeParams } from '../src/lbm/units.js';
import { makeMask, fillPolygon, fillDisc, polygonArea } from '../src/geometry/raster.js';
import { nacaContour, alpha0, thickness, parseNaca } from '../src/geometry/naca.js';
import { buildCase } from '../src/geometry/shapes.js';
import { spectrum, peakFrequency } from '../src/analysis/fft.js';
import { solveVLM } from '../src/analysis/vlm.js';
import { TESTS_3D } from './model3d.tests.js';
import { LAB_TESTS_AERO } from './labs.tests.js';

const DEG = Math.PI / 180;

function result(name, ok, measured, expected, note = '') {
  return { name, ok: !!ok, measured, expected, note };
}

/** Caja/canal con todos los contornos como pared (para tests periódicos). */
function blankMask(nx, ny, fill = CELL.FLUID) {
  const m = new Float32Array(nx * ny * 4);
  for (let c = 0; c < nx * ny; c++) m[4 * c] = fill;
  return m;
}

export const TESTS = [
  {
    name: 'Equilibrio: momentos de orden 0, 1 y 2',
    run() {
      const rho = 1.03, ux = 0.07, uy = -0.04;
      let m0 = 0, mx = 0, my = 0, pxx = 0, pxy = 0, pyy = 0;
      for (let i = 0; i < 9; i++) {
        const e = feq(i, rho, ux, uy);
        m0 += e; mx += CX[i] * e; my += CY[i] * e;
        pxx += CX[i] * CX[i] * e; pxy += CX[i] * CY[i] * e; pyy += CY[i] * CY[i] * e;
      }
      const err = Math.max(Math.abs(m0 - rho), Math.abs(mx - rho * ux), Math.abs(my - rho * uy),
        Math.abs(pxx - rho * (ux * ux + 1 / 3)), Math.abs(pxy - rho * ux * uy), Math.abs(pyy - rho * (uy * uy + 1 / 3)));
      return result(this.name, err < 1e-14, `error máx ${err.toExponential(1)}`, 'Σf = ρ, Σcf = ρu, Σccf = ρ(uu + I/3)');
    },
  },
  {
    name: 'Conservación de masa (caja periódica con obstáculo y LES)',
    run() {
      const nx = 64, ny = 48;
      const mask = blankMask(nx, ny);
      fillDisc(mask, nx, ny, 30, 24, 7, CELL.BODY);
      const s = new LBMCPU({ nx, ny, mask, tau0: 0.52, uIn: 0.08, cs: 0.12, periodicX: true, periodicY: true });
      const m0 = s.mass();
      s.step(1500);
      const rel = Math.abs(s.mass() - m0) / m0;
      return result(this.name, rel < 1e-11, `Δm/m = ${rel.toExponential(1)}`, '< 1e-11 (exacta salvo redondeo)');
    },
  },
  {
    name: 'Couette: pared superior móvil → perfil lineal',
    run() {
      const nx = 4, ny = 34; // paredes en y = 0.5 y y = 32.5 → H = 32
      const mask = blankMask(nx, ny);
      for (let x = 0; x < nx; x++) { mask[4 * x] = CELL.WALL; const k = 4 * ((ny - 1) * nx + x); mask[k] = CELL.WALL; mask[k + 1] = 1; }
      const U = 0.05;
      const s = new LBMCPU({ nx, ny, mask, tau0: 0.8, uIn: U, periodicX: true, u0: 0 });
      s.step(12000);
      let err = 0;
      const H = ny - 2;
      for (let y = 1; y < ny - 1; y++) {
        const exact = U * (y - 0.5) / H;
        err = Math.max(err, Math.abs(s.ux[y * nx + 1] - exact));
      }
      return result(this.name, err / U < 0.005, `error máx ${(100 * err / U).toFixed(3)} % de U`, '< 0.5 % (bounce-back a media celda con velocidad)');
    },
  },
  {
    name: 'Poiseuille: canal con entrada uniforme → perfil parabólico desarrollado',
    run() {
      const nx = 260, ny = 34; // H = 32
      const mask = makeMask(nx, ny, { top: 'wall', bottom: 'wall', sponge: 0 });
      const U = 0.05, H = ny - 2;
      const nu = 0.1;
      const s = new LBMCPU({ nx, ny, mask, tau0: 0.5 + 3 * nu, uIn: U, u0: 1 });
      s.step(14000);
      const x = 200; // Re_H = 16, longitud de entrada ≈ 0.06·Re·H ≈ 31 celdas
      let mean = 0, umax = 0;
      const prof = [];
      for (let y = 1; y < ny - 1; y++) { const u = s.ux[y * nx + x]; prof.push(u); mean += u; umax = Math.max(umax, u); }
      mean /= H;
      // ajuste a la parábola exacta con la misma media
      let err = 0;
      for (let y = 1; y < ny - 1; y++) {
        const eta = (y - 0.5) / H;
        err = Math.max(err, Math.abs(prof[y - 1] - 6 * mean * eta * (1 - eta)));
      }
      const ratio = umax / mean;
      // la parábola discreta en celdas centradas da u_max/u_media = 1.5·(1 − 1/(4·(H/2)²))⁻¹ ≈ 1.5
      return result(this.name, Math.abs(ratio - 1.5) < 0.01 && err / umax < 0.01,
        `u_max/u_media = ${ratio.toFixed(4)}, desviación máx ${(100 * err / umax).toFixed(2)} %`, '1.5 y < 1 %');
    },
  },
  {
    name: 'Cilindro a Re = 100: Strouhal y Cd (CPU, D = 12, bloqueo 10 %)',
    slow: true,
    run() {
      const D = 12, nx = 30 * D, ny = 10 * D;
      const mask = makeMask(nx, ny, { top: 'free', bottom: 'free' });
      const cx = 6 * D, cy = ny / 2 + 0.3;
      fillDisc(mask, nx, ny, cx, cy, D / 2, CELL.BODY);
      const lp = latticeParams({ Uphys: 1, Lphys: 1, Lcells: D, Ulat: 0.1, ReSim: 100 });
      const s = new LBMCPU({ nx, ny, mask, tau0: lp.tau0, uIn: 0.1, cs: 0, tauSponge: 0.3 });
      const every = 10;
      s.step(9000);
      const cl = [], cd = [];
      for (let k = 0; k < 1100; k++) {
        s.step(every);
        const f = s.force(cx, cy);
        cl.push(lp.coef(f.fy)); cd.push(lp.coef(f.fx));
      }
      const pk = peakFrequency(cl, 1 / every);
      const St = pk.f * D / 0.1;
      const Cd = cd.reduce((a, b) => a + b, 0) / cd.length;
      const amp = (Math.max(...cl) - Math.min(...cl)) / 2;
      return result(this.name, St > 0.15 && St < 0.19 && Cd > 1.25 && Cd < 1.7 && amp > 0.15,
        `St = ${St.toFixed(3)}, Cd = ${Cd.toFixed(3)}, Cl' = ±${amp.toFixed(2)}`,
        'St ≈ 0.165, Cd ≈ 1.35 sin confinar; con bloqueo del 10 % y D = 12 celdas se esperan +5–20 % (St 0.15–0.19, Cd 1.25–1.7)');
    },
  },
  {
    name: 'NACA 0012 a α = 0: sustentación nula por simetría',
    slow: true,
    run() {
      const nx = 300, ny = 150;
      const c = buildCase('airfoil', nx, ny, { naca: '0012', alpha: 0, ground: 'none' });
      // centrado exacto para la simetría
      const mask = makeMask(nx, ny, { top: 'free', bottom: 'free' });
      const L = c.Lref;
      const pts = nacaContour('0012', 100).pts.map(([x, y]) => [0.28 * nx + x * L, (ny - 1) / 2 + y * L]);
      fillPolygon(mask, nx, ny, pts, CELL.BODY);
      const lp = latticeParams({ Uphys: 1, Lphys: 1, Lcells: L, Ulat: 0.08, ReSim: 500 });
      const s = new LBMCPU({ nx, ny, mask, tau0: lp.tau0, uIn: 0.08, cs: 0.1, tauSponge: 0.3 });
      s.step(4000);
      const f = s.force(0.28 * nx + 0.25 * L, (ny - 1) / 2);
      const Cl = lp.coef(f.fy), Cd = lp.coef(f.fx);
      return result(this.name, Math.abs(Cl) < 2e-3 && Cd > 0, `Cl = ${Cl.toExponential(2)}, Cd = ${Cd.toFixed(3)}`, '|Cl| < 0.002');
    },
  },
  {
    name: 'NACA 0012 a ±5°: Cl antisimétrico y positivo con α',
    slow: true,
    run() {
      const nx = 300, ny = 150;
      const out = [];
      for (const a of [5, -5]) {
        const mask = makeMask(nx, ny, { top: 'free', bottom: 'free' });
        const L = Math.round(0.21 * nx);
        const rot = -a * DEG, cr = Math.cos(rot), sr = Math.sin(rot);
        const pv = [0.28 * nx + 0.25 * L, (ny - 1) / 2];
        const pts = nacaContour('0012', 100).pts.map(([x, y]) => {
          const X = (x - 0.25) * L, Y = y * L;
          return [pv[0] + cr * X - sr * Y, pv[1] + sr * X + cr * Y];
        });
        fillPolygon(mask, nx, ny, pts, CELL.BODY);
        const lp = latticeParams({ Uphys: 1, Lphys: 1, Lcells: L, Ulat: 0.08, ReSim: 500 });
        const s = new LBMCPU({ nx, ny, mask, tau0: lp.tau0, uIn: 0.08, cs: 0.1, tauSponge: 0.3 });
        s.step(4500);
        const f = s.force(...pv);
        out.push(lp.coef(f.fy));
      }
      const [p, m] = out;
      const asym = Math.abs(p + m) / Math.abs(p);
      return result(this.name, p > 0.1 && m < -0.1 && asym < 0.03, `Cl(+5°) = ${p.toFixed(3)}, Cl(−5°) = ${m.toFixed(3)}`,
        'Cl(+α) = −Cl(−α) (±3 %); a Re = 500 la pendiente es bastante menor que 2π (capa límite gruesa)');
    },
  },
  {
    name: 'Geometría NACA: espesor máximo y área',
    run() {
      const { t } = parseNaca('0012');
      let maxT = 0, xAt = 0;
      for (let k = 0; k <= 1000; k++) { const x = k / 1000; const y = 2 * thickness(t, x); if (y > maxT) { maxT = y; xAt = x; } }
      const area = polygonArea(nacaContour('0012', 200).pts);
      // área del NACA 00xx ≈ 0.685·t·c²
      return result(this.name, Math.abs(maxT - 0.12) < 2e-4 && Math.abs(xAt - 0.30) < 0.01 && Math.abs(area / (0.685 * 0.12) - 1) < 0.01,
        `t_max = ${maxT.toFixed(4)} en x/c = ${xAt.toFixed(2)}, área = ${area.toFixed(5)}`, 't = 0.12 en x/c ≈ 0.30, área ≈ 0.0822');
    },
  },
  {
    name: 'Rasterizado: área de celdas ≈ área del polígono',
    run() {
      const nx = 400, ny = 200;
      const mask = makeMask(nx, ny);
      const pts = nacaContour('2412', 150).pts.map(([x, y]) => [100 + 200 * x, 100 + 200 * y]);
      const n = fillPolygon(mask, nx, ny, pts, CELL.BODY);
      const a = polygonArea(pts);
      return result(this.name, Math.abs(n / a - 1) < 0.02, `${n} celdas vs ${a.toFixed(0)} celdas²`, '±2 %');
    },
  },
  {
    name: 'Teoría de perfil delgado: α0 del NACA 2412',
    run() {
      const a = alpha0('2412') / DEG;
      return result(this.name, Math.abs(a + 2.077) < 0.02, `α0 = ${a.toFixed(3)}°`, '−2.077° (Abbott & von Doenhoff)');
    },
  },
  {
    name: 'Unidades: Re y conversión a SI',
    run() {
      const lp = latticeParams({ Uphys: 50, Lphys: 0.5, Lcells: 200, Ulat: 0.08, ReSim: 5000 });
      const nuBack = (lp.tau0 - 0.5) / 3;
      const ok = Math.abs(lp.RePhys - 50 * 0.5 / 1.516e-5) < 1 && Math.abs(0.08 * 200 / nuBack - 5000) < 1e-6
        && Math.abs(lp.dx - 0.0025) < 1e-12 && Math.abs(lp.dt - 0.0025 * 0.08 / 50) < 1e-15;
      return result(this.name, ok, `τ = ${lp.tau0.toFixed(4)}, Re físico = ${lp.RePhys.toExponential(3)}, Δt = ${(lp.dt * 1e6).toFixed(2)} µs`, 'Re = UL/ν en ambos sistemas');
    },
  },
  {
    name: 'FFT: frecuencia de una señal conocida',
    run() {
      const fs = 100, f0 = 7.3, n = 2048;
      const x = Array.from({ length: n }, (_, k) => Math.sin(2 * Math.PI * f0 * k / fs) + 0.3 * Math.sin(2 * Math.PI * 19 * k / fs) + 0.5);
      const pk = peakFrequency(x, fs);
      return result(this.name, Math.abs(pk.f - f0) < 0.02, `f = ${pk.f.toFixed(3)} Hz`, '7.300 Hz (interpolación parabólica del pico)');
    },
  },
  {
    name: 'VLM: ala rectangular AR = 6 frente a Helmbold',
    run() {
      const r = solveVLM({ span: 6, chord: 1, taper: 1, sweep: 0, twist: 0, alpha: 4, naca: '0012', planform: 'rect', nSpan: 40, nChord: 6 });
      const a = r.CL / (4 * DEG);
      const AR = 6, helm = 2 * Math.PI * AR / (2 + Math.sqrt(AR * AR + 4));
      const q = a / helm;
      return result(this.name, q > 0.90 && q < 1.0 && r.e > 0.93 && r.e < 0.995, `CLα = ${a.toFixed(3)} /rad (${(100 * q).toFixed(1)} % de Helmbold), e = ${r.e.toFixed(3)}`,
        `Helmbold ${helm.toFixed(3)} /rad supone carga elíptica: la rectangular queda un 3–10 % por debajo, e ≈ 0.95–0.99`);
    },
  },
  {
    name: 'VLM: planta elíptica → e ≈ 1 y CLα de Jones (borde corregido)',
    run() {
      const AR = 8;
      const r = solveVLM({ span: AR * Math.PI / 4, chord: 1, planform: 'elliptic', sweep: 0, twist: 0, alpha: 4, naca: '0012', nSpan: 48, nChord: 4 });
      const a = r.CL / (4 * DEG);
      // Jones: CLα = 2π·AR / (AR·E + 2), E = semiperímetro de la planta / envergadura (Ramanujan)
      const A = r.span / 2, B = 0.5, hh = ((A - B) / (A + B)) ** 2;
      const E = Math.PI * (A + B) * (1 + 3 * hh / (10 + Math.sqrt(4 - 3 * hh))) / (2 * r.span);
      const jones = 2 * Math.PI * AR / (AR * E + 2);
      return result(this.name, r.e > 0.985 && r.e < 1.01 && Math.abs(a / jones - 1) < 0.03, `e = ${r.e.toFixed(3)}, CLα = ${a.toFixed(3)} (AR = ${r.AR.toFixed(2)})`, `e ≈ 1, CLα ≈ ${jones.toFixed(3)} /rad (±3 %)`);
    },
  },
  {
    name: 'VLM: efecto suelo (imágenes)',
    run() {
      const base = { span: 1.6, chord: 0.4, taper: 1, sweep: 0, twist: 0, alpha: 4, naca: '4412', planform: 'rect', nSpan: 30, nChord: 6 };
      const free = solveVLM(base), near = solveVLM({ ...base, height: 0.1 });
      const invFree = solveVLM({ ...base, inverted: true }), invNear = solveVLM({ ...base, inverted: true, height: 0.1 });
      // factor de resistencia inducida a igual CL: k = CDi/CL²; Wieselsberger: k_suelo/k_libre = 1 − σ
      const hb = 0.1 / base.span, sigma = (1 - 1.32 * hb) / (1.05 + 7.4 * hb);
      const ratio = (near.CDi / near.CL ** 2) / (free.CDi / free.CL ** 2);
      const ok = near.CL > free.CL && invNear.CL < invFree.CL && invFree.CL < 0 && Math.abs(ratio / (1 - sigma) - 1) < 0.2;
      return result(this.name, ok,
        `CL ${free.CL.toFixed(3)} → ${near.CL.toFixed(3)} (invertida ${invFree.CL.toFixed(3)} → ${invNear.CL.toFixed(3)}); CDi/CL² ×${ratio.toFixed(3)}`,
        `más |CL| cerca del suelo; CDi/CL² ×${(1 - sigma).toFixed(3)} según Wieselsberger (h/b = ${hb.toFixed(3)}, ±20 %)`);
    },
  },
];

// importación de modelos 3D, cortes, voxelizado, solver 3D de referencia y análisis sencillo
TESTS.push(...TESTS_3D);
// prácticas guiadas (lógica con adaptador simulado; Ala 3D con el VLM real)
TESTS.push(...LAB_TESTS_AERO);

export async function runAll({ includeSlow = true, onResult = null } = {}) {
  const out = [];
  for (const t of TESTS) {
    if (t.slow && !includeSlow) continue;
    const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
    let r;
    try { r = await t.run(); } catch (e) { r = result(t.name, false, 'excepción', '', String(e && e.stack || e)); }
    r.ms = (typeof performance !== 'undefined' ? performance : Date).now() - t0;
    out.push(r);
    if (onResult) onResult(r);
    await new Promise(res => setTimeout(res, 0)); // cede el hilo (navegador)
  }
  return out;
}
