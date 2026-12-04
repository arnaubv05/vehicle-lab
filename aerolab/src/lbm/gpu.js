// Solver LBM D2Q9 en GPU con WebGL2 (texturas RGBA32F, múltiples render targets).
import * as S from './shaders.js';

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    const lines = src.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n');
    throw new Error(`Error de shader: ${log}\n${lines.slice(0, 4000)}`);
  }
  return sh;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Error de enlace: ' + gl.getProgramInfoLog(p));
  const loc = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const u = gl.getActiveUniform(p, i); loc[u.name] = gl.getUniformLocation(p, u.name); }
  return { p, loc };
}

export function checkWebGL2(canvas) {
  const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
  if (!gl) return { ok: false, reason: 'Este navegador no soporta WebGL2.' };
  if (!gl.getExtension('EXT_color_buffer_float')) return { ok: false, reason: 'La GPU no permite renderizar a texturas float (EXT_color_buffer_float).' };
  return { ok: true, gl };
}

export class LBMGPU {
  constructor(gl, nx, ny) {
    this.gl = gl; this.nx = nx; this.ny = ny;
    this.params = { tau0: 0.6, cs: 0.1, tauSponge: 0.4, uIn: 0.08 };
    this.steps = 0;
    this.vao = gl.createVertexArray();
    const P = this.prog = {};
    P.init = program(gl, S.VS_QUAD, S.FS_INIT);
    P.step = program(gl, S.VS_QUAD, S.FS_STEP);
    P.force = program(gl, S.VS_QUAD, S.FS_FORCE);
    P.reduce = program(gl, S.VS_QUAD, S.FS_REDUCE);
    P.probe = program(gl, S.VS_QUAD, S.FS_PROBE);
    P.mean = program(gl, S.VS_QUAD, S.FS_MEAN);
    P.derived = program(gl, S.VS_QUAD, S.FS_DERIVED);
    P.dye = program(gl, S.VS_QUAD, S.FS_DYE);
    P.part = program(gl, S.VS_QUAD, S.FS_PARTICLES);
    P.down = program(gl, S.VS_QUAD, S.FS_DOWNSAMPLE);
    P.display = program(gl, S.VS_QUAD, S.FS_DISPLAY);
    P.pdraw = program(gl, S.VS_PARTICLES, S.FS_PARTICLES_DRAW);

    const T = this.tex = {};
    T.F = [0, 1].map(() => [0, 1, 2].map(() => this.texture(nx, ny)));
    T.mask = this.texture(nx, ny);
    T.force = this.texture(nx, ny);
    T.mean = [this.texture(nx, ny), this.texture(nx, ny)];
    T.d0 = this.texture(nx, ny); T.d1 = this.texture(nx, ny);
    T.dye = [this.texture(nx, ny), this.texture(nx, ny)];
    this.cur = 0; this.meanCur = 0; this.dyeCur = 0;
    this.fbF = [0, 1].map(k => this.fbo(T.F[k]));
    this.fbForce = this.fbo([T.force]);
    this.fbMean = T.mean.map(t => this.fbo([t]));
    this.fbDerived = this.fbo([T.d0, T.d1]);
    this.fbDye = T.dye.map(t => this.fbo([t]));
    // pirámide de reducción
    this.red = [];
    let w = nx, h = ny;
    while (w > 1 || h > 1) {
      w = Math.ceil(w / 8); h = Math.ceil(h / 8);
      const t = this.texture(w, h);
      this.red.push({ w, h, t, fb: this.fbo([t]).fb });
    }
    this.readBuf = new Float32Array(4);
    this.maskData = null;
    this.probeCount = 0;
    this.setParticles(16384);
  }

  texture(w, h, data = null) {
    const gl = this.gl;
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  fbo(texs) {
    const gl = this.gl;
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    texs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
    gl.drawBuffers(texs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    if (st !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Framebuffer incompleto: ' + st);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { fb, n: texs.length };
  }

  bindTex(prog, name, tex, unit) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.uniform1i(prog.loc[name], unit);
  }

  run(prog, fbo, w, h, setup) {
    const gl = this.gl;
    gl.useProgram(prog.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo ? fbo.fb : null);
    gl.viewport(0, 0, w, h);
    setup(prog.loc, prog);
    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  setMask(mask) {
    const gl = this.gl;
    this.maskData = mask;
    gl.bindTexture(gl.TEXTURE_2D, this.tex.mask);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, this.nx, this.ny, 0, gl.RGBA, gl.FLOAT, mask);
  }

  /** Sube solo un rectángulo de la máscara (pincel). */
  updateMaskRect(x0, y0, w, h) {
    const gl = this.gl, nx = this.nx;
    x0 = Math.max(0, x0); y0 = Math.max(0, y0);
    w = Math.min(this.nx - x0, w); h = Math.min(this.ny - y0, h);
    if (w <= 0 || h <= 0) return;
    const sub = new Float32Array(w * h * 4);
    for (let j = 0; j < h; j++) sub.set(this.maskData.subarray(4 * ((y0 + j) * nx + x0), 4 * ((y0 + j) * nx + x0 + w)), 4 * j * w);
    gl.bindTexture(gl.TEXTURE_2D, this.tex.mask);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x0, y0, w, h, gl.RGBA, gl.FLOAT, sub);
  }

  setParams(p) { Object.assign(this.params, p); }

  reset(u0 = 1) {
    const { nx, ny } = this;
    this.run(this.prog.init, this.fbF[this.cur], nx, ny, loc => {
      this.bindTex(this.prog.init, 'uMask', this.tex.mask, 0);
      this.gl.uniform1f(loc.uUin, this.params.uIn);
      this.gl.uniform1f(loc.uU0, u0);
    });
    this.steps = 0;
    this.resetMean();
    this.clearDye();
    this.resetParticles();
  }

  step(n = 1) {
    const gl = this.gl, P = this.prog.step, { nx, ny } = this, pr = this.params;
    gl.useProgram(P.p);
    gl.viewport(0, 0, nx, ny);
    gl.bindVertexArray(this.vao);
    gl.uniform1f(P.loc.uTau0, pr.tau0);
    gl.uniform1f(P.loc.uCs, pr.cs);
    gl.uniform1f(P.loc.uTauSponge, pr.tauSponge);
    gl.uniform1f(P.loc.uUin, pr.uIn);
    gl.uniform1f(P.loc.uKick, pr.kick || 0);
    this.bindTex(P, 'uMask', this.tex.mask, 3);
    for (let k = 0; k < n; k++) {
      const src = this.tex.F[this.cur], dst = this.fbF[1 - this.cur];
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
      this.bindTex(P, 'uF0', src[0], 0);
      this.bindTex(P, 'uF1', src[1], 1);
      this.bindTex(P, 'uF2', src[2], 2);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      this.cur = 1 - this.cur;
    }
    this.steps += n;
  }

  readTexel(fb, x = 0, y = 0, w = 1, h = 1, out = null) {
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb.fb);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    const buf = out || new Float32Array(4 * w * h);
    gl.readPixels(x, y, w, h, gl.RGBA, gl.FLOAT, buf);
    return buf;
  }

  /** Fuerza total sobre los cuerpos (unidades de red). */
  readForces(ref = [0, 0]) {
    const gl = this.gl, { nx, ny } = this;
    const F = this.tex.F[this.cur];
    this.run(this.prog.force, this.fbForce, nx, ny, loc => {
      this.bindTex(this.prog.force, 'uF0', F[0], 0);
      this.bindTex(this.prog.force, 'uF1', F[1], 1);
      this.bindTex(this.prog.force, 'uMask', this.tex.mask, 2);
      gl.uniform1f(loc.uUin, this.params.uIn);
      gl.uniform2f(loc.uRef, ref[0], ref[1]);
      gl.uniform2i(loc.uN, nx, ny);
    });
    let src = this.tex.force, sw = nx, sh = ny;
    for (const r of this.red) {
      this.run(this.prog.reduce, r, r.w, r.h, loc => {
        this.bindTex(this.prog.reduce, 'uSrc', src, 0);
        gl.uniform2i(loc.uSrcN, sw, sh);
      });
      src = r.t; sw = r.w; sh = r.h;
    }
    const v = this.readTexel(this.red[this.red.length - 1], 0, 0, 1, 1, this.readBuf);
    return { fx: v[0], fy: v[1], mz: v[2], fy2: v[3] };
  }

  /** Sondas: probes = [{x, y, nx, ny, tx, ty}] */
  setProbes(probes) {
    const gl = this.gl;
    const n = Math.max(1, probes.length);
    this.probeCount = probes.length;
    const a = new Float32Array(n * 4), b = new Float32Array(n * 4);
    probes.forEach((p, k) => { a.set([p.x, p.y, p.nx, p.ny], 4 * k); b.set([p.tx, p.ty, 0, 0], 4 * k); });
    if (this.tex.probeA) { gl.deleteTexture(this.tex.probeA); gl.deleteTexture(this.tex.probeB); gl.deleteTexture(this.tex.probeOut); }
    this.tex.probeA = this.texture(n, 1, a);
    this.tex.probeB = this.texture(n, 1, b);
    this.tex.probeOut = this.texture(n, 1);
    this.fbProbe = this.fbo([this.tex.probeOut]);
    this.probeBuf = new Float32Array(n * 4);
  }

  readProbes(dP = 2.0, dU = 1.4) {
    if (!this.probeCount) return null;
    const gl = this.gl, n = this.probeCount;
    this.run(this.prog.probe, this.fbProbe, n, 1, loc => {
      this.bindTex(this.prog.probe, 'uF2', this.tex.F[this.cur][2], 0);
      this.bindTex(this.prog.probe, 'uMask', this.tex.mask, 1);
      this.bindTex(this.prog.probe, 'uProbeA', this.tex.probeA, 2);
      this.bindTex(this.prog.probe, 'uProbeB', this.tex.probeB, 3);
      gl.uniform1f(loc.uDP, dP); gl.uniform1f(loc.uDU, dU);
    });
    return this.readTexel(this.fbProbe, 0, 0, n, 1, this.probeBuf);
  }

  resetMean() {
    const gl = this.gl;
    // copia el estado actual a la media
    for (let k = 0; k < 2; k++) {
      this.run(this.prog.mean, this.fbMean[k], this.nx, this.ny, loc => {
        this.bindTex(this.prog.mean, 'uF2', this.tex.F[this.cur][2], 0);
        this.bindTex(this.prog.mean, 'uMean', this.tex.mean[1 - k], 1);
        gl.uniform1f(loc.uA, 1.0);
      });
    }
  }

  updateMean(a) {
    const gl = this.gl, k = 1 - this.meanCur;
    this.run(this.prog.mean, this.fbMean[k], this.nx, this.ny, loc => {
      this.bindTex(this.prog.mean, 'uF2', this.tex.F[this.cur][2], 0);
      this.bindTex(this.prog.mean, 'uMean', this.tex.mean[this.meanCur], 1);
      gl.uniform1f(loc.uA, a);
    });
    this.meanCur = k;
  }

  derive(useMean, U, L) {
    const gl = this.gl;
    this.run(this.prog.derived, this.fbDerived, this.nx, this.ny, loc => {
      this.bindTex(this.prog.derived, 'uSrc', useMean ? this.tex.mean[this.meanCur] : this.tex.F[this.cur][2], 0);
      this.bindTex(this.prog.derived, 'uMask', this.tex.mask, 1);
      gl.uniform1i(loc.uFromMean, useMean ? 1 : 0);
      gl.uniform1f(loc.uU, U); gl.uniform1f(loc.uL, L);
      gl.uniform2i(loc.uN, this.nx, this.ny);
    });
  }

  clearDye() {
    const gl = this.gl;
    for (const fb of this.fbDye) { gl.bindFramebuffer(gl.FRAMEBUFFER, fb.fb); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); }
  }

  advectDye(steps, spacing = 16, decay = 0.9995) {
    const gl = this.gl, k = 1 - this.dyeCur;
    this.run(this.prog.dye, this.fbDye[k], this.nx, this.ny, loc => {
      this.bindTex(this.prog.dye, 'uDye', this.tex.dye[this.dyeCur], 0);
      this.bindTex(this.prog.dye, 'uF2', this.tex.F[this.cur][2], 1);
      this.bindTex(this.prog.dye, 'uMask', this.tex.mask, 2);
      gl.uniform1f(loc.uSteps, steps); gl.uniform1f(loc.uSpacing, spacing); gl.uniform1f(loc.uDecay, decay);
      gl.uniform2i(loc.uN, this.nx, this.ny);
    });
    this.dyeCur = k;
  }

  setParticles(n) {
    const gl = this.gl;
    const PS = Math.ceil(Math.sqrt(n));
    this.PS = PS;
    if (this.tex.P) { this.tex.P.forEach(t => gl.deleteTexture(t)); }
    this.tex.P = [this.texture(PS, PS), this.texture(PS, PS)];
    this.fbP = this.tex.P.map(t => this.fbo([t]));
    this.pCur = 0;
    this.resetParticles();
  }

  resetParticles() {
    const gl = this.gl, PS = this.PS;
    const d = new Float32Array(PS * PS * 4);
    for (let k = 0; k < PS * PS; k++) {
      d[4 * k] = 1.5 + Math.random() * (this.nx - 5);
      d[4 * k + 1] = 1.5 + Math.random() * (this.ny - 3);
      d[4 * k + 2] = 200 + Math.random() * 400;
      d[4 * k + 3] = 4000 + Math.random() * 12000;
    }
    gl.bindTexture(gl.TEXTURE_2D, this.tex.P[this.pCur]);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, PS, PS, 0, gl.RGBA, gl.FLOAT, d);
  }

  advectParticles(steps) {
    const gl = this.gl, k = 1 - this.pCur;
    this.run(this.prog.part, this.fbP[k], this.PS, this.PS, loc => {
      this.bindTex(this.prog.part, 'uP', this.tex.P[this.pCur], 0);
      this.bindTex(this.prog.part, 'uF2', this.tex.F[this.cur][2], 1);
      this.bindTex(this.prog.part, 'uMask', this.tex.mask, 2);
      gl.uniform1f(loc.uSteps, steps); gl.uniform1f(loc.uSeed, Math.random() * 100);
      gl.uniform2i(loc.uN, this.nx, this.ny);
    });
    this.pCur = k;
  }

  /** Velocidad media por bloques S×S (para líneas de corriente). */
  readDownsampled(S = 4, useMean = false) {
    const gl = this.gl;
    const w = Math.ceil(this.nx / S), h = Math.ceil(this.ny / S);
    if (!this.down || this.down.w !== w || this.down.h !== h) {
      const t = this.texture(w, h);
      this.down = { w, h, t, fb: this.fbo([t]).fb, buf: new Float32Array(w * h * 4) };
    }
    this.run(this.prog.down, this.down, w, h, loc => {
      this.bindTex(this.prog.down, 'uSrc', useMean ? this.tex.mean[this.meanCur] : this.tex.F[this.cur][2], 0);
      this.bindTex(this.prog.down, 'uMask', this.tex.mask, 1);
      gl.uniform1i(loc.uFromMean, useMean ? 1 : 0); gl.uniform1i(loc.uS, S);
      gl.uniform2i(loc.uN, this.nx, this.ny);
    });
    this.readTexel(this.down, 0, 0, w, h, this.down.buf);
    return { w, h, S, data: this.down.buf };
  }

  /** Valores derivados en una celda: [|u|/U, ux/U, uy/U, Cp, ωL/U, sólido]. */
  readDerivedAt(x, y) {
    const gl = this.gl;
    x = Math.max(0, Math.min(this.nx - 1, Math.round(x))); y = Math.max(0, Math.min(this.ny - 1, Math.round(y)));
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbDerived.fb);
    const a = new Float32Array(4), b = new Float32Array(4);
    gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, a);
    gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(x, y, 1, 1, gl.RGBA, gl.FLOAT, b);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return [a[0], a[1], a[2], a[3], b[0], b[1]];
  }

  /** Lee las distribuciones completas (para el test de consistencia CPU↔GPU). */
  readState() {
    const { nx, ny } = this, gl = this.gl;
    const out = [];
    for (let k = 0; k < 3; k++) {
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.tex.F[this.cur][k], 0);
      const buf = new Float32Array(nx * ny * 4);
      gl.readPixels(0, 0, nx, ny, gl.RGBA, gl.FLOAT, buf);
      gl.deleteFramebuffer(fb);
      out.push(buf);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return out;
  }

  /** Dibuja en el canvas. v = {origin:[x,y], cpp, field, cmap, range:[a,b], dyeAlpha, particles, pSize, pColor, bg, solid} */
  render(v, cw, ch) {
    const gl = this.gl;
    this.run(this.prog.display, null, cw, ch, loc => {
      const P = this.prog.display;
      this.bindTex(P, 'uD0', this.tex.d0, 0);
      this.bindTex(P, 'uD1', this.tex.d1, 1);
      this.bindTex(P, 'uMask', this.tex.mask, 2);
      this.bindTex(P, 'uDye', this.tex.dye[this.dyeCur], 3);
      gl.uniform2f(loc.uOrigin, v.origin[0], v.origin[1]);
      gl.uniform1f(loc.uCPP, v.cpp);
      gl.uniform2i(loc.uN, this.nx, this.ny);
      gl.uniform1i(loc.uField, v.field);
      gl.uniform1i(loc.uCmap, v.cmap);
      gl.uniform2f(loc.uRange, v.range[0], v.range[1]);
      gl.uniform1f(loc.uMid, v.mid ?? 0.5 * (v.range[0] + v.range[1]));
      gl.uniform1f(loc.uDyeAlpha, v.dyeAlpha);
      gl.uniform3fv(loc.uBg, v.bg); gl.uniform3fv(loc.uSolid, v.solid);
    });
    if (v.particles) {
      const P = this.prog.pdraw;
      gl.useProgram(P.p);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.bindTex(P, 'uP', this.tex.P[this.pCur], 0);
      gl.uniform1i(P.loc.uPS, this.PS);
      gl.uniform2f(P.loc.uOrigin, v.origin[0], v.origin[1]);
      gl.uniform2f(P.loc.uCanvas, cw, ch);
      gl.uniform1f(P.loc.uCPP, v.cpp);
      gl.uniform1f(P.loc.uSize, v.pSize);
      gl.uniform4fv(P.loc.uColor, v.pColor);
      gl.drawArrays(gl.POINTS, 0, this.PS * this.PS);
      gl.disable(gl.BLEND);
    }
  }

  dispose() {
    const gl = this.gl;
    const del = t => t && gl.deleteTexture(t);
    this.tex.F.flat().forEach(del); [this.tex.mask, this.tex.force, this.tex.d0, this.tex.d1, ...this.tex.mean, ...this.tex.dye, ...this.tex.P, this.tex.probeA, this.tex.probeB, this.tex.probeOut].forEach(del);
    this.red.forEach(r => del(r.t));
    if (this.down) del(this.down.t);
  }
}
