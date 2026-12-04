// Tests del solver de GPU (solo navegador, WebGL2). Comparan con el solver de CPU y con referencias.
import { LBMGPU, checkWebGL2 } from '../src/lbm/gpu.js';
import { LBMCPU } from '../src/lbm/cpu.js';
import { CELL } from '../src/lbm/d2q9.js';
import { latticeParams } from '../src/lbm/units.js';
import { makeMask, fillDisc } from '../src/geometry/raster.js';
import { buildCase } from '../src/geometry/shapes.js';
import { peakFrequency } from '../src/analysis/fft.js';

const DEG = Math.PI / 180;
const frame = () => new Promise(r => requestAnimationFrame(() => r()));
const result = (name, ok, measured, expected, note = '') => ({ name, ok: !!ok, measured, expected, note });

/** Avanza n pasos en bloques, cediendo al navegador; cb(step) cada `every` pasos. */
async function advance(gpu, n, { every = 100, cb = null, ramp = 0, uIn = 0.08, kick = null } = {}) {
  const chunk = Math.min(every, 200);
  let done = 0;
  while (done < n) {
    const k = Math.min(chunk, n - done);
    const s = gpu.steps;
    if (ramp) { const t = Math.min(1, s / ramp); gpu.setParams({ uIn: uIn * t * t * (3 - 2 * t) }); }
    if (kick) gpu.setParams({ kick: s > kick[0] && s < kick[1] ? kick[2] : 0 });
    gpu.step(k);
    done += k;
    if (cb && gpu.steps % every === 0) cb(gpu.steps);
    if (done % 1000 < chunk) await frame();
  }
}

function canvas() {
  const c = document.createElement('canvas');
  c.width = 16; c.height = 16;
  return checkWebGL2(c);
}

export const GPU_TESTS = [
  {
    name: 'GPU ↔ CPU: mismo campo y misma fuerza tras 400 pasos (LES activa)',
    async run(gl) {
      const nx = 160, ny = 80;
      const mask = makeMask(nx, ny, { top: 'free', bottom: 'free' });
      fillDisc(mask, nx, ny, 40, 40.3, 6, CELL.BODY);
      const P = { tau0: 0.52, cs: 0.12, tauSponge: 0.35, uIn: 0.08 };
      const cpu = new LBMCPU({ nx, ny, mask, tau0: P.tau0, uIn: P.uIn, cs: P.cs, tauSponge: P.tauSponge, u0: 1 });
      const gpu = new LBMGPU(gl, nx, ny);
      gpu.setMask(mask); gpu.setParams(P); gpu.reset(1);
      cpu.step(400); gpu.step(400);
      const [, , m] = gpu.readState();
      let du = 0, dr = 0;
      for (let c = 0; c < nx * ny; c++) {
        dr = Math.max(dr, Math.abs(m[4 * c + 1] - cpu.rho[c]));
        du = Math.max(du, Math.hypot(m[4 * c + 2] - cpu.ux[c], m[4 * c + 3] - cpu.uy[c]) / P.uIn);
      }
      const fg = gpu.readForces([40, 40.3]), fc = cpu.force(40, 40.3);
      const dF = Math.abs(fg.fx - fc.fx) / Math.abs(fc.fx);
      gpu.dispose();
      return result(this.name, du < 2e-3 && dr < 2e-4 && dF < 2e-3, `máx |Δu|/U = ${du.toExponential(1)}, máx |Δρ| = ${dr.toExponential(1)}, ΔFx/Fx = ${dF.toExponential(1)}`,
        'diferencias de redondeo float32 (GPU) frente a float64 (CPU): < 2·10⁻³');
    },
  },
  {
    name: 'GPU: cilindro a Re = 100 (D = 32 celdas, bloqueo 8 %)',
    async run(gl) {
      const nx = 768, ny = 384;
      const c = buildCase('cylinder', nx, ny, { spin: 0 });
      const D = c.Lref;
      const lp = latticeParams({ Uphys: 1, Lphys: 1, Lcells: D, Ulat: 0.08, ReSim: 100 });
      const gpu = new LBMGPU(gl, nx, ny);
      gpu.setMask(c.mask); gpu.setParams({ tau0: lp.tau0, cs: 0, tauSponge: 0.35, uIn: 0.08 }); gpu.reset(1);
      const cl = [], cd = [];
      const every = 40, t0 = lp.stepsFor(28), t1 = lp.stepsFor(62);
      await advance(gpu, t1, { every, kick: [lp.stepsFor(1), lp.stepsFor(6), 0.01], cb: s => { if (s > t0) { const F = gpu.readForces(c.ref); cl.push(lp.coef(F.fy)); cd.push(lp.coef(F.fx)); } } });
      gpu.dispose();
      const pk = peakFrequency(cl, 1 / every);
      const St = pk.f * D / 0.08;
      const Cd = cd.reduce((a, b) => a + b, 0) / cd.length;
      const amp = (Math.max(...cl) - Math.min(...cl)) / 2;
      return result(this.name, St > 0.155 && St < 0.185 && Cd > 1.28 && Cd < 1.55 && amp > 0.2,
        `St = ${St.toFixed(3)}, Cd = ${Cd.toFixed(3)}, Cl' = ±${amp.toFixed(3)}`,
        'St ≈ 0.164–0.166 y Cd ≈ 1.33–1.35 sin confinar (Williamson; Park et al.); el bloqueo los sube unos %');
    },
  },
  {
    name: 'GPU: NACA 0012 a ±4°, Re = 5000 — sustentación viscosa y antisimétrica',
    async run(gl) {
      const nx = 768, ny = 384;
      const out = {};
      for (const a of [4, -4]) {
        const c = buildCase('airfoil', nx, ny, { naca: '0012', alpha: a, ground: 'none' });
        const lp = latticeParams({ Uphys: 1, Lphys: 1, Lcells: c.Lref, Ulat: 0.08, ReSim: 5000 });
        const gpu = new LBMGPU(gl, nx, ny);
        gpu.setMask(c.mask); gpu.setParams({ tau0: lp.tau0, cs: 0.1, tauSponge: 0.35, uIn: 0 }); gpu.reset(0);
        const cl = [], cd = [];
        const t0 = lp.stepsFor(5), t1 = lp.stepsFor(8);
        await advance(gpu, t1, { every: 50, ramp: lp.stepsFor(1), cb: s => { if (s > t0) { const F = gpu.readForces(c.ref); cl.push(lp.coef(F.fy)); cd.push(lp.coef(F.fx)); } } });
        gpu.dispose();
        out[a] = { cl: cl.reduce((x, y) => x + y, 0) / cl.length, cd: cd.reduce((x, y) => x + y, 0) / cd.length };
      }
      const thin = 2 * Math.PI * 4 * DEG, p = out[4], m = out[-4];
      const asym = Math.abs(p.cl + m.cl) / Math.abs(p.cl);
      return result(this.name, p.cl > 0.05 && p.cl < thin && asym < 0.08 && p.cd > 0.01,
        `Cl(+4°) = ${p.cl.toFixed(3)} (${(100 * p.cl / thin).toFixed(0)} % de 2πα), Cl(−4°) = ${m.cl.toFixed(3)}, Cd = ${p.cd.toFixed(4)}`,
        '0 < Cl < 2πα = 0.439 (la viscosidad reduce la circulación) y Cl(−α) = −Cl(α) (±8 %). A Re ≈ 5·10³ los perfiles finos tienen sustentación no lineal por separación laminar, así que el porcentaje es orientativo');
    },
  },
  {
    name: 'GPU: efecto suelo 2D — ala invertida más cerca del suelo da más carga',
    async run(gl) {
      const nx = 768, ny = 384;
      const out = {};
      for (const hc of [1.0, 0.25]) {
        const c = buildCase('airfoil', nx, ny, { naca: '4412', alpha: 4, inverted: true, ground: 'moving', hc });
        const lp = latticeParams({ Uphys: 1, Lphys: 1, Lcells: c.Lref, Ulat: 0.08, ReSim: 5000 });
        const gpu = new LBMGPU(gl, nx, ny);
        gpu.setMask(c.mask); gpu.setParams({ tau0: lp.tau0, cs: 0.1, tauSponge: 0.35, uIn: 0 }); gpu.reset(0);
        const cl = [];
        const t0 = lp.stepsFor(5), t1 = lp.stepsFor(7.5);
        await advance(gpu, t1, { every: 50, ramp: lp.stepsFor(1), cb: s => { if (s > t0) cl.push(lp.coef(gpu.readForces(c.ref).fy)); } });
        gpu.dispose();
        out[hc] = cl.reduce((a, b) => a + b, 0) / cl.length;
      }
      const gain = out[0.25] / out[1.0];
      return result(this.name, out[1.0] < 0 && gain > 1.1, `Cl(h/c = 1) = ${out[1.0].toFixed(3)}, Cl(h/c = 0.25) = ${out[0.25].toFixed(3)} (×${gain.toFixed(2)})`,
        'carga mayor cerca del suelo con suelo móvil (Zerihan & Zhang 2000: ~×1.3–1.6 entre h/c = 1 y 0.25 a Re alto)');
    },
  },
];

export async function runGPU({ onResult = null } = {}) {
  const chk = canvas();
  if (!chk.ok) return [result('WebGL2 disponible', false, chk.reason, 'WebGL2 + EXT_color_buffer_float')];
  const out = [];
  for (const t of GPU_TESTS) {
    const t0 = performance.now();
    let r;
    try { r = await t.run(chk.gl); } catch (e) { r = result(t.name, false, 'excepción', '', String(e && e.stack || e)); }
    r.ms = performance.now() - t0;
    out.push(r);
    if (onResult) onResult(r);
    await frame();
  }
  return out;
}
