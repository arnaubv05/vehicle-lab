// Solver 3D D3Q19 en la GPU con WebGPU (compute shaders). Mismo esquema que cpu3d.js:
// arrastre «pull» + BGK regularizado + LES de Smagorinsky, rebote a media celda en los sólidos con fuerza por
// intercambio de momento (acumulada por columna x con sumas atómicas en coma fija), suelo deslizante / fijo /
// móvil, reflexión especular en laterales y techo (plano de simetría en y = 0), entrada en equilibrio y salida a
// presión constante con esponja. Un segundo núcleo extrae el campo (ρ, u) submuestreado y promediado en el tiempo.

import { Q, CX, CY, CZ, W, OPP, MX, MY, MZ } from './d3q19.js';

const WG = 64;
const FSCALE = 1 << 20;            // coma fija para las sumas atómicas de fuerza
export const GROUND_DAMP = 0.105;  // τ extra en la primera fila sobre el suelo móvil (como en el 2D: 0,3 × 0,35)

const arr = (name, type, v) => `const ${name} = array<${type}, ${v.length}>(${v.map(x => (type === 'f32' ? x.toFixed(9) : String(x))).join(', ')});`;

const STEP_WGSL = /* wgsl */`
struct P { nx: u32, ny: u32, nz: u32, N: u32, tau0: f32, ksm: f32, uIn: f32, uGround: f32,
           groundMode: u32, measure: u32, spongeStart: u32, tauSponge: f32, fscale: f32, groundDamp: f32, p1: f32, p2: f32 };
@group(0) @binding(0) var<uniform> prm: P;
@group(0) @binding(1) var<storage, read> fin: array<f32>;
@group(0) @binding(2) var<storage, read_write> fout: array<f32>;
@group(0) @binding(3) var<storage, read> flags: array<u32>;
@group(0) @binding(4) var<storage, read_write> bins: array<atomic<i32>>;
${arr('CX', 'i32', CX)}
${arr('CY', 'i32', CY)}
${arr('CZ', 'i32', CZ)}
${arr('W', 'f32', W)}
${arr('OPP', 'u32', OPP)}
${arr('MX', 'u32', MX)}
${arr('MY', 'u32', MY)}
${arr('MZ', 'u32', MZ)}

@compute @workgroup_size(${WG}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let nx = prm.nx; let ny = prm.ny; let nz = prm.nz; let N = prm.N;
  let x = gid.x; let y = gid.y; let z = gid.z;
  if (x >= nx || y >= ny || z >= nz) { return; }
  let o = x + nx * (y + ny * z);
  let t = flags[o];
  if (t == 1u) { for (var q = 0u; q < 19u; q++) { fout[q * N + o] = W[q]; } return; }
  if (t == 2u) {
    let u = prm.uIn; let usq = 1.5 * u * u;
    for (var q = 0u; q < 19u; q++) { let cu = f32(CX[q]) * u; fout[q * N + o] = W[q] * (1.0 + 3.0 * cu + 4.5 * cu * cu - usq); }
    return;
  }
  let outlet = t == 3u;
  var cx = x; if (outlet) { cx = x - 1u; }
  let c = cx + nx * (y + ny * z);
  var f: array<f32, 19>;
  var fx = 0.0; var fy = 0.0; var fz = 0.0;
  let meas = prm.measure == 1u && !outlet;
  for (var q = 0u; q < 19u; q++) {
    var sx = i32(cx) - CX[q]; var sy = i32(y) - CY[q]; var sz = i32(z) - CZ[q]; var qq = q;
    var bounced = false;
    if (sz < 0) {
      if (prm.groundMode == 0u) { sz = i32(z); qq = MZ[qq]; }
      else {
        var uw = 0.0; if (prm.groundMode == 2u) { uw = prm.uGround; }
        f[q] = fin[OPP[q] * N + c] + 6.0 * W[q] * f32(CX[q]) * uw;
        bounced = true;
      }
    } else if (sz >= i32(nz)) { sz = i32(z); qq = MZ[qq]; }
    if (!bounced) {
      if (sy < 0 || sy >= i32(ny)) { sy = i32(y); qq = MY[qq]; }
      if (sx < 0 || sx >= i32(nx)) { sx = i32(cx); qq = MX[qq]; }
      let s = u32(sx) + nx * (u32(sy) + ny * u32(sz));
      if (flags[s] == 1u) {
        let fo = fin[OPP[q] * N + c];
        f[q] = fo;
        // intercambio de momento sin la presión de referencia (ρ0 = 1): el total no cambia en una superficie cerrada,
        // pero el reparto por columnas deja de llevar ±p0·área en cada cara frontal o trasera
        if (meas) { let g = fo - W[q]; fx -= 2.0 * f32(CX[q]) * g; fy -= 2.0 * f32(CY[q]) * g; fz -= 2.0 * f32(CZ[q]) * g; }
      } else { f[q] = fin[qq * N + s]; }
    }
  }
  if (meas && (fx != 0.0 || fy != 0.0 || fz != 0.0)) {
    let b = 4u * x;
    atomicAdd(&bins[b], i32(round(fx * prm.fscale)));
    atomicAdd(&bins[b + 1u], i32(round(fy * prm.fscale)));
    atomicAdd(&bins[b + 2u], i32(round(fz * prm.fscale)));
    atomicAdd(&bins[b + 3u], i32(round(fx * (f32(z) + 0.5) * prm.fscale)));
  }
  var rho = 0.0; var mx = 0.0; var my = 0.0; var mz = 0.0;
  for (var q = 0u; q < 19u; q++) { let v = f[q]; rho += v; mx += f32(CX[q]) * v; my += f32(CY[q]) * v; mz += f32(CZ[q]) * v; }
  let ux = mx / rho; let uy = my / rho; let uz = mz / rho;
  var pxx = 0.0; var pyy = 0.0; var pzz = 0.0; var pxy = 0.0; var pxz = 0.0; var pyz = 0.0;
  for (var q = 0u; q < 19u; q++) {
    let v = f[q]; let a = f32(CX[q]); let b = f32(CY[q]); let d = f32(CZ[q]);
    pxx += a * a * v; pyy += b * b * v; pzz += d * d * v; pxy += a * b * v; pxz += a * d * v; pyz += b * d * v;
  }
  pxx -= rho * (ux * ux + 1.0 / 3.0); pyy -= rho * (uy * uy + 1.0 / 3.0); pzz -= rho * (uz * uz + 1.0 / 3.0);
  pxy -= rho * ux * uy; pxz -= rho * ux * uz; pyz -= rho * uy * uz;
  var t0 = prm.tau0;
  if (cx >= prm.spongeStart) { let u = f32(cx - prm.spongeStart) / max(1.0, f32(nx - 1u - prm.spongeStart)); t0 += prm.tauSponge * u * u; }
  // el rebote con pared móvil es inestable con τ cerca de ½: 3 capas con algo más de viscosidad sobre el suelo
  if (prm.groundMode == 2u && z < 3u) { t0 += prm.groundDamp * (1.0 - f32(z) / 3.0); }
  var tau = t0;
  if (prm.ksm > 0.0) {
    let qn = sqrt(pxx * pxx + pyy * pyy + pzz * pzz + 2.0 * (pxy * pxy + pxz * pxz + pyz * pyz));
    tau = 0.5 * (t0 + sqrt(t0 * t0 + prm.ksm * qn / rho));
  }
  let om = (1.0 - 1.0 / tau) * 4.5;
  let usq = ux * ux + uy * uy + uz * uz;
  var dd = 0.0; if (outlet) { dd = 1.0 - rho; }
  for (var q = 0u; q < 19u; q++) {
    let a = f32(CX[q]); let b = f32(CY[q]); let e = f32(CZ[q]);
    let cu = a * ux + b * uy + e * uz;
    let qpi = (a * a - 1.0 / 3.0) * pxx + (b * b - 1.0 / 3.0) * pyy + (e * e - 1.0 / 3.0) * pzz + 2.0 * (a * b * pxy + a * e * pxz + b * e * pyz);
    let base = 1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * usq;
    fout[q * N + o] = W[q] * (rho * base + om * qpi + dd * base);
  }
}`;

const INIT_WGSL = /* wgsl */`
struct P { nx: u32, ny: u32, nz: u32, N: u32, u0: f32, p0: f32, p1: f32, p2: f32 };
@group(0) @binding(0) var<uniform> prm: P;
@group(0) @binding(1) var<storage, read_write> f: array<f32>;
@group(0) @binding(2) var<storage, read> flags: array<u32>;
${arr('CX', 'i32', CX)}
${arr('W', 'f32', W)}
@compute @workgroup_size(${WG}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= prm.nx || gid.y >= prm.ny || gid.z >= prm.nz) { return; }
  let o = gid.x + prm.nx * (gid.y + prm.ny * gid.z);
  var u = prm.u0; if (flags[o] == 1u) { u = 0.0; }
  for (var q = 0u; q < 19u; q++) { let cu = f32(CX[q]) * u; f[q * prm.N + o] = W[q] * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * u * u); }
}`;

// campo (ρ, ux, uy, uz) en una rejilla submuestreada cada `ds` celdas, promediado en el tiempo con peso `alpha`
const MACRO_WGSL = /* wgsl */`
struct P { nx: u32, ny: u32, nz: u32, N: u32, ds: u32, mx: u32, my: u32, mz: u32, alpha: f32, p0: f32, p1: f32, p2: f32 };
@group(0) @binding(0) var<uniform> prm: P;
@group(0) @binding(1) var<storage, read> f: array<f32>;
@group(0) @binding(2) var<storage, read> flags: array<u32>;
@group(0) @binding(3) var<storage, read_write> outv: array<vec4<f32>>;
${arr('CX', 'i32', CX)}
${arr('CY', 'i32', CY)}
${arr('CZ', 'i32', CZ)}
@compute @workgroup_size(${WG}, 1, 1)
fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x >= prm.mx || gid.y >= prm.my || gid.z >= prm.mz) { return; }
  let x = min(gid.x * prm.ds, prm.nx - 1u); let y = min(gid.y * prm.ds, prm.ny - 1u); let z = min(gid.z * prm.ds, prm.nz - 1u);
  let o = x + prm.nx * (y + prm.ny * z);
  let k = gid.x + prm.mx * (gid.y + prm.my * gid.z);
  var v = vec4<f32>(0.0, 0.0, 0.0, 0.0);
  if (flags[o] != 1u) {
    var rho = 0.0; var m = vec3<f32>(0.0, 0.0, 0.0);
    for (var q = 0u; q < 19u; q++) { let a = f[q * prm.N + o]; rho += a; m += vec3<f32>(f32(CX[q]), f32(CY[q]), f32(CZ[q])) * a; }
    v = vec4<f32>(rho, m / rho);
  }
  if (prm.alpha >= 1.0 || v.x == 0.0) { outv[k] = v; } else { outv[k] = mix(outv[k], v, prm.alpha); }
}`;

/** Abre WebGPU con los límites de memoria que permita la tarjeta. */
export async function openWebGPU() {
  if (!navigator.gpu) throw new Error('este navegador no tiene WebGPU (usa Chrome o Edge actualizados)');
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) throw new Error('no hay adaptador WebGPU (la GPU o el controlador no lo admiten)');
  const lim = adapter.limits;
  const device = await adapter.requestDevice({ requiredLimits: { maxStorageBufferBindingSize: lim.maxStorageBufferBindingSize, maxBufferSize: lim.maxBufferSize } });
  const info = adapter.info || {};
  return { adapter, device, maxBuffer: Math.min(lim.maxStorageBufferBindingSize, lim.maxBufferSize), name: [info.vendor, info.architecture].filter(Boolean).join(' ') };
}

export class LBM3DGPU {
  constructor(device, nx, ny, nz) {
    this.device = device; this.nx = nx; this.ny = ny; this.nz = nz; this.N = nx * ny * nz;
    const N = this.N, S = GPUBufferUsage;
    const fBytes = Q * N * 4;
    this.fA = device.createBuffer({ size: fBytes, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.fB = device.createBuffer({ size: fBytes, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.flagsBuf = device.createBuffer({ size: N * 4, usage: S.STORAGE | S.COPY_DST });
    this.binsBuf = device.createBuffer({ size: nx * 16, usage: S.STORAGE | S.COPY_SRC | S.COPY_DST });
    this.binsRead = device.createBuffer({ size: nx * 16, usage: S.MAP_READ | S.COPY_DST });
    this.uMeas = device.createBuffer({ size: 64, usage: S.UNIFORM | S.COPY_DST });
    this.uNo = device.createBuffer({ size: 64, usage: S.UNIFORM | S.COPY_DST });
    this.uInit = device.createBuffer({ size: 32, usage: S.UNIFORM | S.COPY_DST });
    this.uMacro = device.createBuffer({ size: 48, usage: S.UNIFORM | S.COPY_DST });
    const mk = code => device.createComputePipeline({ layout: 'auto', compute: { module: device.createShaderModule({ code }), entryPoint: 'main' } });
    this.pStep = mk(STEP_WGSL); this.pInit = mk(INIT_WGSL); this.pMacro = mk(MACRO_WGSL);
    const bg = (fin, fout, u) => device.createBindGroup({ layout: this.pStep.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: u } }, { binding: 1, resource: { buffer: fin } }, { binding: 2, resource: { buffer: fout } },
      { binding: 3, resource: { buffer: this.flagsBuf } }, { binding: 4, resource: { buffer: this.binsBuf } }] });
    this.bgAB = [bg(this.fA, this.fB, this.uNo), bg(this.fA, this.fB, this.uMeas)];
    this.bgBA = [bg(this.fB, this.fA, this.uNo), bg(this.fB, this.fA, this.uMeas)];
    this.cur = 0;                  // 0: el estado está en fA; 1: en fB
    this.steps = 0;
    this.params = { tau0: 0.6, cs: 0, uIn: 0.05, uGround: 0, groundMode: 0, spongeStart: nx, tauSponge: 0 };
    this.groups = [Math.ceil(nx / WG), ny, nz];
  }

  setFlags(flags) { this.device.queue.writeBuffer(this.flagsBuf, 0, flags instanceof Uint32Array ? flags : Uint32Array.from(flags)); }

  setParams(p) {
    Object.assign(this.params, p);
    const P = this.params;
    const write = (buf, measure) => {
      const b = new ArrayBuffer(64), u = new Uint32Array(b), f = new Float32Array(b);
      u[0] = this.nx; u[1] = this.ny; u[2] = this.nz; u[3] = this.N;
      f[4] = P.tau0; f[5] = 18 * Math.SQRT2 * P.cs * P.cs; f[6] = P.uIn; f[7] = P.uGround;
      u[8] = P.groundMode; u[9] = measure ? 1 : 0; u[10] = P.spongeStart; f[11] = P.tauSponge; f[12] = FSCALE; f[13] = P.groundDamp ?? GROUND_DAMP;
      this.device.queue.writeBuffer(buf, 0, b);
    };
    write(this.uNo, false); write(this.uMeas, true);
  }

  init(u0 = 0) {
    const b = new ArrayBuffer(32), u = new Uint32Array(b), f = new Float32Array(b);
    u[0] = this.nx; u[1] = this.ny; u[2] = this.nz; u[3] = this.N; f[4] = u0;
    this.device.queue.writeBuffer(this.uInit, 0, b);
    const enc = this.device.createCommandEncoder();
    for (const buf of [this.fA, this.fB]) {
      const pass = enc.beginComputePass();
      pass.setPipeline(this.pInit);
      pass.setBindGroup(0, this.device.createBindGroup({ layout: this.pInit.getBindGroupLayout(0), entries: [
        { binding: 0, resource: { buffer: this.uInit } }, { binding: 1, resource: { buffer: buf } }, { binding: 2, resource: { buffer: this.flagsBuf } }] }));
      pass.dispatchWorkgroups(...this.groups);
      pass.end();
    }
    this.device.queue.submit([enc.finish()]);
    this.cur = 0; this.steps = 0;
  }

  /** n pasos; si measure, el último acumula las fuerzas en los bins (que se ponen a cero antes). */
  step(n = 1, measure = false) {
    if (n <= 0) return;
    const enc = this.device.createCommandEncoder();
    for (let s = 0; s < n; s++) {
      const m = measure && s === n - 1 ? 1 : 0;
      if (m) enc.clearBuffer(this.binsBuf);
      const pass = enc.beginComputePass();
      pass.setPipeline(this.pStep);
      pass.setBindGroup(0, (this.cur === 0 ? this.bgAB : this.bgBA)[m]);
      pass.dispatchWorkgroups(...this.groups);
      pass.end();
      this.cur ^= 1;
    }
    // (no se copia si hay una lectura en curso: el buffer de lectura estaría mapeado)
    if (measure && !this.binsPending) { enc.copyBufferToBuffer(this.binsBuf, 0, this.binsRead, 0, this.nx * 16); this.binsFresh = true; }
    this.device.queue.submit([enc.finish()]);
    this.steps += n;
  }

  /** Lee las fuerzas del último paso medido: Float64Array(4·nx) con Fx, Fy, Fz, Fx·z por columna (unidades de red). */
  async readBins() {
    this.binsPending = true; this.binsFresh = false;
    await this.binsRead.mapAsync(GPUMapMode.READ);
    const a = new Int32Array(this.binsRead.getMappedRange().slice(0));
    this.binsRead.unmap();
    this.binsPending = false;
    const out = new Float64Array(a.length);
    for (let i = 0; i < a.length; i++) out[i] = a[i] / FSCALE;
    return out;
  }

  /**
   * Campo (ρ, ux, uy, uz) cada `ds` celdas, promediado en el tiempo con peso alpha (1 = instantáneo).
   * Devuelve { data: Float32Array(4·mx·my·mz), mx, my, mz, ds }. ρ = 0 marca celdas sólidas.
   */
  async readMacro(ds = 2, alpha = 1) {
    const mx = Math.ceil(this.nx / ds), my = Math.ceil(this.ny / ds), mz = Math.ceil(this.nz / ds), M = mx * my * mz;
    if (!this.macroBuf || this.macroDs !== ds) {
      if (this.macroBuf) { this.macroBuf.destroy(); this.macroRead.destroy(); }
      this.macroBuf = this.device.createBuffer({ size: M * 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
      this.macroRead = this.device.createBuffer({ size: M * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      this.macroDs = ds; alpha = 1;
    }
    const b = new ArrayBuffer(48), u = new Uint32Array(b), f = new Float32Array(b);
    u[0] = this.nx; u[1] = this.ny; u[2] = this.nz; u[3] = this.N; u[4] = ds; u[5] = mx; u[6] = my; u[7] = mz; f[8] = alpha;
    this.device.queue.writeBuffer(this.uMacro, 0, b);
    const enc = this.device.createCommandEncoder();
    const pass = enc.beginComputePass();
    pass.setPipeline(this.pMacro);
    pass.setBindGroup(0, this.device.createBindGroup({ layout: this.pMacro.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.uMacro } }, { binding: 1, resource: { buffer: this.cur === 0 ? this.fA : this.fB } },
      { binding: 2, resource: { buffer: this.flagsBuf } }, { binding: 3, resource: { buffer: this.macroBuf } }] }));
    pass.dispatchWorkgroups(Math.ceil(mx / WG), my, mz);
    pass.end();
    enc.copyBufferToBuffer(this.macroBuf, 0, this.macroRead, 0, M * 16);
    this.device.queue.submit([enc.finish()]);
    await this.macroRead.mapAsync(GPUMapMode.READ);
    const data = new Float32Array(this.macroRead.getMappedRange().slice(0));
    this.macroRead.unmap();
    return { data, mx, my, mz, ds };
  }

  /** Copia completa de las distribuciones (solo para pruebas con mallas pequeñas). */
  async readF() {
    const bytes = Q * this.N * 4;
    const rb = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
    const enc = this.device.createCommandEncoder();
    enc.copyBufferToBuffer(this.cur === 0 ? this.fA : this.fB, 0, rb, 0, bytes);
    this.device.queue.submit([enc.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(rb.getMappedRange().slice(0));
    rb.unmap(); rb.destroy();
    return out;
  }

  done() { return this.device.queue.onSubmittedWorkDone(); }

  dispose() { for (const b of [this.fA, this.fB, this.flagsBuf, this.binsBuf, this.binsRead, this.uMeas, this.uNo, this.uInit, this.uMacro, this.macroBuf, this.macroRead]) if (b) b.destroy(); }
}
