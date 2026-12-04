// Tests del solver 3D en la GPU (WebGPU, solo navegador): comparación con la referencia de CPU y una esfera
// a Re = 50 frente a la correlación de Schiller y Naumann.
import { openWebGPU, LBM3DGPU } from '../src/lbm3d/gpu3d.js';
import { LBM3DCPU } from '../src/lbm3d/cpu3d.js';
import { Q, CX, CY, CZ, FLAG, GROUND } from '../src/lbm3d/d3q19.js';

function result(name, ok, measured, expected, note = '') { return { name, ok: !!ok, measured, expected, note }; }

function channelFlags(nx, ny, nz, solid) {
  const f = new Uint32Array(nx * ny * nz);
  for (let z = 0; z < nz; z++) for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
    const i = x + nx * (y + ny * z);
    if (x === 0) f[i] = FLAG.INLET; else if (x === nx - 1) f[i] = FLAG.OUTLET; else if (solid(x, y, z)) f[i] = FLAG.SOLID;
  }
  return f;
}

export const GPU3D_TESTS = [
  {
    name: 'GPU 3D ↔ CPU 3D: mismo campo y misma fuerza tras 200 pasos (suelo móvil, simetría, LES, esponja)',
    async run(dev) {
      const nx = 40, ny = 14, nz = 16;
      const flags = channelFlags(nx, ny, nz, (x, y, z) => x >= 12 && x < 18 && y < 4 && z >= 2 && z < 7);
      const prm = { tau0: 0.53, cs: 0.12, uIn: 0.06, uGround: 0.06, groundMode: GROUND.MOVING, spongeStart: 30, tauSponge: 0.3 };
      const cpu = new LBM3DCPU(nx, ny, nz, { ...prm, flags: Uint8Array.from(flags) });
      cpu.init(0.06); cpu.step(200, true);
      const gpu = new LBM3DGPU(dev.device, nx, ny, nz);
      gpu.setFlags(flags); gpu.setParams(prm); gpu.init(0.06); gpu.step(200, true);
      const f = await gpu.readF(), bins = await gpu.readBins();
      gpu.dispose();
      const N = nx * ny * nz;
      let du = 0;
      for (let c = 0; c < N; c++) {
        if (flags[c] === FLAG.SOLID) continue;
        let rg = 0, mg = [0, 0, 0], rc = 0, mc = [0, 0, 0];
        for (let q = 0; q < Q; q++) {
          const a = f[q * N + c], b = cpu.f[q * N + c];
          rg += a; rc += b; mg[0] += CX[q] * a; mg[1] += CY[q] * a; mg[2] += CZ[q] * a; mc[0] += CX[q] * b; mc[1] += CY[q] * b; mc[2] += CZ[q] * b;
        }
        for (let k = 0; k < 3; k++) du = Math.max(du, Math.abs(mg[k] / rg - mc[k] / rc) / 0.06);
      }
      let Fg = [0, 0, 0]; for (let i = 0; i < nx; i++) for (let k = 0; k < 3; k++) Fg[k] += bins[4 * i + k];
      const Fc = cpu.force();
      const dF = Math.abs(Fg[0] - Fc[0]) / Math.abs(Fc[0]);
      return result(this.name, du < 1e-3 && dF < 1e-3, `máx |Δu|/U = ${du.toExponential(1)}, ΔFx/Fx = ${dF.toExponential(1)}`, '< 1e-3 (float32 en GPU frente a float64 en CPU)');
    },
  },
  {
    name: 'GPU 3D: esfera a Re = 50 (D = 12 celdas, media maqueta)',
    async run(dev) {
      const D = 12, R = D / 2, nx = 168, ny = 48, nz = 96, xc = 42, zc = 48;
      const flags = channelFlags(nx, ny, nz, (x, y, z) => (x + 0.5 - xc) ** 2 + (y + 0.5) ** 2 + (z + 0.5 - zc) ** 2 < R * R);
      const U = 0.05, Re = 50, nu = U * D / Re;
      const gpu = new LBM3DGPU(dev.device, nx, ny, nz);
      gpu.setFlags(flags); gpu.setParams({ tau0: 0.5 + 3 * nu, cs: 0, uIn: U, groundMode: GROUND.SLIP, spongeStart: nx - 30, tauSponge: 0.3 });
      gpu.init(U);
      gpu.step(5000);
      let sum = 0, n = 0;
      for (let k = 0; k < 20; k++) { gpu.step(100, true); const b = await gpu.readBins(); let fx = 0; for (let i = 0; i < nx; i++) fx += b[4 * i]; sum += fx; n++; }
      gpu.dispose();
      const Fx = 2 * sum / n;                                 // media maqueta → ×2
      const Cd = Fx / (0.5 * U * U * Math.PI * R * R);
      const ref = 24 / Re * (1 + 0.15 * Re ** 0.687);
      return result(this.name, Math.abs(Cd - ref) / ref < 0.15, `Cd = ${Cd.toFixed(3)}`, `${ref.toFixed(3)} (Schiller-Naumann, ±15 %: esfera escalonada de 12 celdas y algo de bloqueo)`);
    },
  },
];

export async function runGPU3D({ onResult = null } = {}) {
  let dev;
  try { dev = await openWebGPU(); } catch (e) { const r = result('WebGPU disponible (CFD 3D)', false, String(e.message || e), 'WebGPU con buffers de almacenamiento grandes'); if (onResult) onResult(r); return [r]; }
  const out = [];
  for (const t of GPU3D_TESTS) {
    const t0 = performance.now();
    let r;
    try { r = await t.run(dev); } catch (e) { r = result(t.name, false, 'excepción', '', String(e && e.stack || e)); }
    r.ms = performance.now() - t0;
    out.push(r);
    if (onResult) onResult(r);
  }
  dev.device.destroy();
  return out;
}
