// Shaders GLSL ES 3.00 del solver LBM y de la visualización.
// Convención: el texel (x, y) es la celda (x, y), con centro en coordenadas de red (x, y).

const HEAD = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`;

const LATTICE = `
const vec2 C[9] = vec2[9](vec2(0,0), vec2(1,0), vec2(0,1), vec2(-1,0), vec2(0,-1), vec2(1,1), vec2(-1,1), vec2(-1,-1), vec2(1,-1));
const float Wt[9] = float[9](4.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/9.0, 1.0/36.0, 1.0/36.0, 1.0/36.0, 1.0/36.0);
const int OPP[9] = int[9](0, 3, 4, 1, 2, 7, 8, 5, 6);
int cellType(vec4 m) { return int(m.x + 0.5); }
bool solidT(int t) { return t == 1 || t == 2 || t == 5; }
float feqi(int i, float rho, vec2 u) {
  float cu = dot(C[i], u);
  return Wt[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * dot(u, u));
}
`;

export const VS_QUAD = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/** Inicialización: equilibrio a la velocidad de cada tipo de celda. */
export const FS_INIT = HEAD + LATTICE + `
uniform sampler2D uMask;
uniform float uUin, uU0;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 m = texelFetch(uMask, p, 0);
  int t = cellType(m);
  vec2 u = vec2(0.0);
  if (t == 0 || t == 4) u = vec2(uU0 * uUin, 0.0);
  else if (t == 3) u = m.yz * uUin;
  float f[9];
  for (int i = 0; i < 9; i++) f[i] = feqi(i, 1.0, u);
  o0 = vec4(f[1], f[2], f[3], f[4]);
  o1 = vec4(f[5], f[6], f[7], f[8]);
  o2 = vec4(f[0], 1.0, u);
}`;

/** Paso LBM fusionado (pull + BGK regularizado + Smagorinsky). Salida: f1–4, f5–8, (f0, ρ, ux, uy). */
export const FS_STEP = HEAD + LATTICE + `
uniform sampler2D uF0, uF1, uF2, uMask;
uniform float uTau0, uCs, uTauSponge, uUin, uKick;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;

float comp(ivec2 s, int i) {
  if (i <= 4) return texelFetch(uF0, s, 0)[i - 1];
  return texelFetch(uF1, s, 0)[i - 5];
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 m = texelFetch(uMask, p, 0);
  int t = cellType(m);
  bool outlet = t == 4;
  if (outlet) { p.x -= 1; m = texelFetch(uMask, p, 0); t = cellType(m); }
  if (solidT(t)) {
    o0 = vec4(1.0 / 9.0); o1 = vec4(1.0 / 36.0); o2 = vec4(4.0 / 9.0, 1.0, 0.0, 0.0);
    return;
  }
  if (t == 3) {
    vec2 u = m.yz * uUin + vec2(0.0, uKick);
    float e[9];
    for (int i = 0; i < 9; i++) e[i] = feqi(i, 1.0, u);
    o0 = vec4(e[1], e[2], e[3], e[4]); o1 = vec4(e[5], e[6], e[7], e[8]); o2 = vec4(e[0], 1.0, u);
    return;
  }
  vec4 a = texelFetch(uF0, p, 0), b = texelFetch(uF1, p, 0), c2 = texelFetch(uF2, p, 0);
  float own[9] = float[9](c2.x, a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w);
  float f[9];
  f[0] = own[0];
  for (int i = 1; i < 9; i++) {
    ivec2 s = p - ivec2(C[i]);
    vec4 ms = texelFetch(uMask, s, 0);
    if (solidT(cellType(ms))) f[i] = own[OPP[i]] + 6.0 * Wt[i] * dot(C[i], ms.yz * uUin);
    else f[i] = comp(s, i);
  }
  float rho = 0.0; vec2 j = vec2(0.0);
  for (int i = 0; i < 9; i++) { rho += f[i]; j += C[i] * f[i]; }
  vec2 u = j / rho;
  float usq = dot(u, u);
  float pxx = 0.0, pyy = 0.0, pxy = 0.0;
  float eq[9];
  for (int i = 0; i < 9; i++) {
    float cu = dot(C[i], u);
    eq[i] = Wt[i] * rho * (1.0 + 3.0 * cu + 4.5 * cu * cu - 1.5 * usq);
    float ne = f[i] - eq[i];
    pxx += C[i].x * C[i].x * ne; pyy += C[i].y * C[i].y * ne; pxy += C[i].x * C[i].y * ne;
  }
  float tau0 = uTau0 + m.w * uTauSponge;
  float tau = tau0;
  if (uCs > 0.0) {
    float pn = sqrt(pxx * pxx + pyy * pyy + 2.0 * pxy * pxy);
    tau = 0.5 * (tau0 + sqrt(tau0 * tau0 + 18.0 * 1.41421356 * uCs * uCs * pn / rho));
  }
  float om = 1.0 - 1.0 / tau;
  for (int i = 0; i < 9; i++) {
    vec2 c = C[i];
    float q = (c.x * c.x - 1.0 / 3.0) * pxx + (c.y * c.y - 1.0 / 3.0) * pyy + 2.0 * c.x * c.y * pxy;
    f[i] = eq[i] + om * 4.5 * Wt[i] * q;
  }
  if (outlet) {
    // salida a presión constante: f ← f + (1 − ρ)·feq(1, u)
    for (int i = 0; i < 9; i++) f[i] += (1.0 - rho) * feqi(i, 1.0, u);
    rho = 1.0;
  }
  o0 = vec4(f[1], f[2], f[3], f[4]);
  o1 = vec4(f[5], f[6], f[7], f[8]);
  o2 = vec4(f[0], rho, u);
}`;

/** Intercambio de momento por celda fluida: (Fx, Fy, Mz, Fy del elemento 2). */
export const FS_FORCE = HEAD + LATTICE + `
uniform sampler2D uF0, uF1, uMask;
uniform float uUin;
uniform vec2 uRef;
uniform ivec2 uN;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (cellType(texelFetch(uMask, p, 0)) != 0) { o = vec4(0.0); return; }
  vec4 a = texelFetch(uF0, p, 0), b = texelFetch(uF1, p, 0);
  float own[9] = float[9](0.0, a.x, a.y, a.z, a.w, b.x, b.y, b.z, b.w);
  vec4 acc = vec4(0.0);
  for (int i = 1; i < 9; i++) {
    ivec2 q = p + ivec2(C[i]);
    if (q.x < 0 || q.y < 0 || q.x >= uN.x || q.y >= uN.y) continue;
    vec4 mq = texelFetch(uMask, q, 0);
    int t = cellType(mq);
    if (t != 1 && t != 5) continue;
    float mo = 2.0 * own[i] - 6.0 * Wt[i] * dot(C[i], mq.yz * uUin);
    vec2 F = mo * C[i];
    vec2 r = vec2(p) + 0.5 * C[i] - uRef;
    acc.xy += F;
    acc.z += r.x * F.y - r.y * F.x;
    if (t == 5) acc.w += F.y;
  }
  o = acc;
}`;

/** Reducción por bloques de 8×8. */
export const FS_REDUCE = HEAD + `
uniform sampler2D uSrc;
uniform ivec2 uSrcN;
out vec4 o;
void main() {
  ivec2 b = ivec2(gl_FragCoord.xy) * 8;
  vec4 s = vec4(0.0);
  for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
    ivec2 q = b + ivec2(i, j);
    if (q.x < uSrcN.x && q.y < uSrcN.y) s += texelFetch(uSrc, q, 0);
  }
  o = s;
}`;

/** Muestreo bilineal de (ρ, ux, uy) solo sobre celdas fluidas. */
const SAMPLE_FLUID = `
vec3 sampleFluid(sampler2D src, sampler2D msk, vec2 q, int ch) {
  vec2 b = floor(q); vec2 t = q - b;
  ivec2 i0 = ivec2(b);
  vec3 acc = vec3(0.0); float wsum = 0.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    ivec2 c = i0 + ivec2(i, j);
    float w = (i == 0 ? 1.0 - t.x : t.x) * (j == 0 ? 1.0 - t.y : t.y);
    int ty = int(texelFetch(msk, c, 0).x + 0.5);
    if (ty == 1 || ty == 2 || ty == 5) continue;
    vec4 v = texelFetch(src, c, 0);
    acc += w * (ch == 0 ? v.yzw : v.xyz);
    wsum += w;
  }
  return wsum > 1e-6 ? acc / wsum : vec3(1.0, 0.0, 0.0);
}
`;

/** Sondas de superficie: (ρ a dP, velocidad tangencial a dU, ux, uy). */
export const FS_PROBE = HEAD + SAMPLE_FLUID + `
uniform sampler2D uF2, uMask, uProbeA, uProbeB;
uniform float uDP, uDU;
out vec4 o;
void main() {
  ivec2 k = ivec2(gl_FragCoord.xy);
  vec4 pa = texelFetch(uProbeA, k, 0); // x, y, nx, ny
  vec4 pb = texelFetch(uProbeB, k, 0); // tx, ty
  vec3 mp = sampleFluid(uF2, uMask, pa.xy + pa.zw * uDP, 0);
  vec3 mu = sampleFluid(uF2, uMask, pa.xy + pa.zw * uDU, 0);
  o = vec4(mp.x, dot(mu.yz, pb.xy), mu.yz);
}`;

/** Media exponencial de (ρ, ux, uy). */
export const FS_MEAN = HEAD + `
uniform sampler2D uF2, uMean;
uniform float uA;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 cur = texelFetch(uF2, p, 0).yzw;
  vec3 m = texelFetch(uMean, p, 0).xyz;
  o = vec4(mix(m, cur, uA), 1.0);
}`;

/** Campos derivados normalizados: o0 = (|u|/U, ux/U, uy/U, Cp), o1 = (ω·L/U, sólido, 0, 0). */
export const FS_DERIVED = HEAD + LATTICE + `
uniform sampler2D uSrc, uMask;
uniform int uFromMean;   // 1: uSrc = media (ρ, ux, uy); 0: uSrc = F2 (f0, ρ, ux, uy)
uniform float uU, uL;
uniform ivec2 uN;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
vec3 mac(ivec2 c) { vec4 v = texelFetch(uSrc, c, 0); return uFromMean == 1 ? v.xyz : v.yzw; }
bool sol(ivec2 c) { return solidT(cellType(texelFetch(uMask, c, 0))); }
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  bool s = sol(p);
  vec3 m = mac(p);
  ivec2 e = ivec2(min(p.x + 1, uN.x - 1), p.y), w = ivec2(max(p.x - 1, 0), p.y);
  ivec2 n = ivec2(p.x, min(p.y + 1, uN.y - 1)), so = ivec2(p.x, max(p.y - 1, 0));
  vec3 me = sol(e) ? m : mac(e), mw = sol(w) ? m : mac(w), mn = sol(n) ? m : mac(n), ms = sol(so) ? m : mac(so);
  float dx = (sol(e) || sol(w)) ? 1.0 : 2.0, dy = (sol(n) || sol(so)) ? 1.0 : 2.0;
  float vort = (me.z - mw.z) / dx - (mn.y - ms.y) / dy;
  vec2 u = m.yz / uU;
  float cp = (m.x - 1.0) / 3.0 / (0.5 * uU * uU);
  if (s) { o0 = vec4(0.0); o1 = vec4(0.0, 1.0, 0.0, 0.0); return; }
  o0 = vec4(length(u), u, cp);
  o1 = vec4(vort * uL / uU, 0.0, 0.0, 0.0);
}`;

/** Humo: advección semi-lagrangiana de un escalar pasivo inyectado en un peine a la entrada. */
export const FS_DYE = HEAD + LATTICE + `
uniform sampler2D uDye, uF2, uMask;
uniform float uSteps, uSpacing, uDecay;
uniform ivec2 uN;
out vec4 o;
float dyeAt(vec2 q) {
  q = clamp(q, vec2(0.0), vec2(uN) - 1.001);
  vec2 b = floor(q); vec2 t = q - b; ivec2 i = ivec2(b);
  float a = texelFetch(uDye, i, 0).x, bb = texelFetch(uDye, i + ivec2(1, 0), 0).x;
  float c = texelFetch(uDye, i + ivec2(0, 1), 0).x, d = texelFetch(uDye, i + ivec2(1, 1), 0).x;
  return mix(mix(a, bb, t.x), mix(c, d, t.x), t.y);
}
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (solidT(cellType(texelFetch(uMask, p, 0)))) { o = vec4(0.0); return; }
  vec2 u = texelFetch(uF2, p, 0).zw;
  vec2 q = vec2(p) - u * uSteps;
  float d = dyeAt(q) * uDecay;
  if (p.x < 4 && mod(float(p.y), uSpacing) < 2.0) d = 1.0;
  o = vec4(d, 0.0, 0.0, 1.0);
}`;

/** Partículas trazadoras: (x, y, edad, vida). */
export const FS_PARTICLES = HEAD + LATTICE + `
uniform sampler2D uP, uF2, uMask;
uniform float uSteps, uSeed;
uniform ivec2 uN;
out vec4 o;
float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
vec2 velAt(vec2 q) {
  q = clamp(q, vec2(0.0), vec2(uN) - 1.001);
  vec2 b = floor(q); vec2 t = q - b; ivec2 i = ivec2(b);
  vec2 a = texelFetch(uF2, i, 0).zw, bb = texelFetch(uF2, i + ivec2(1, 0), 0).zw;
  vec2 c = texelFetch(uF2, i + ivec2(0, 1), 0).zw, d = texelFetch(uF2, i + ivec2(1, 1), 0).zw;
  return mix(mix(a, bb, t.x), mix(c, d, t.x), t.y);
}
void main() {
  ivec2 k = ivec2(gl_FragCoord.xy);
  vec4 s = texelFetch(uP, k, 0);
  vec2 x = s.xy;
  vec2 v1 = velAt(x);
  vec2 v2 = velAt(x + 0.5 * uSteps * v1);
  x += uSteps * v2;
  float age = s.z + uSteps;
  bool dead = x.x < 1.0 || x.x > float(uN.x) - 3.0 || x.y < 1.0 || x.y > float(uN.y) - 2.0 || age > s.w;
  if (!dead) dead = solidT(cellType(texelFetch(uMask, ivec2(x + 0.5), 0)));
  if (dead) {
    float r1 = hash(vec2(k) + uSeed), r2 = hash(vec2(k).yx + uSeed * 1.37);
    x = vec2(1.5 + 2.0 * r1, 1.5 + r2 * (float(uN.y) - 3.0));
    age = 0.0;
  }
  o = vec4(x, age, s.w);
}`;

/** Submuestreo de la velocidad por bloques (para líneas de corriente en CPU). */
export const FS_DOWNSAMPLE = HEAD + LATTICE + `
uniform sampler2D uSrc, uMask;
uniform int uFromMean, uS;
uniform ivec2 uN;
out vec4 o;
void main() {
  ivec2 b = ivec2(gl_FragCoord.xy) * uS;
  vec2 acc = vec2(0.0); float nf = 0.0, ns = 0.0;
  for (int j = 0; j < 8; j++) for (int i = 0; i < 8; i++) {
    if (i >= uS || j >= uS) continue;
    ivec2 c = b + ivec2(i, j);
    if (c.x >= uN.x || c.y >= uN.y) continue;
    if (solidT(cellType(texelFetch(uMask, c, 0)))) { ns += 1.0; continue; }
    vec4 v = texelFetch(uSrc, c, 0);
    acc += uFromMean == 1 ? v.yz : v.zw; nf += 1.0;
  }
  o = vec4(nf > 0.0 ? acc / nf : vec2(0.0), ns / max(1.0, nf + ns), 1.0);
}`;

/** Visualización del campo con mapas de color. */
export const FS_DISPLAY = HEAD + `
uniform sampler2D uD0, uD1, uMask, uDye;
uniform vec2 uOrigin;      // coordenada de red en la esquina inferior izquierda del canvas
uniform float uCPP;        // celdas por píxel
uniform ivec2 uN;
uniform int uField;        // 0 |u|, 1 ux, 2 uy, 3 Cp, 4 vorticidad, 5 humo
uniform int uCmap;         // 0 secuencial, 1 divergente
uniform vec2 uRange;
uniform float uMid;
uniform float uDyeAlpha;
uniform vec3 uBg, uSolid;
out vec4 o;

vec3 viridis(float t) {
  t = clamp(t, 0.0, 1.0);
  const vec3 c0 = vec3(0.2777, 0.0054, 0.3341), c1 = vec3(0.1051, 1.4046, 1.3846), c2 = vec3(-0.3309, 0.2148, 0.0951);
  const vec3 c3 = vec3(-4.6342, -5.7991, -19.3324), c4 = vec3(6.2283, 14.1799, 56.6906), c5 = vec3(4.7764, -13.7451, -65.3530), c6 = vec3(-5.4355, 4.6459, 26.3124);
  return c0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * (c5 + t * c6)))));
}
vec3 diverging(float t) {
  // divergente de centro oscuro (tipo «icefire»): azul claro → azul → negro → rojo → amarillo claro
  t = clamp(t, 0.0, 1.0);
  vec3 c0 = vec3(0.75, 0.93, 1.00), c1 = vec3(0.16, 0.47, 0.92), c2 = vec3(0.06, 0.07, 0.10), c3 = vec3(0.86, 0.22, 0.16), c4 = vec3(1.00, 0.88, 0.55);
  if (t < 0.25) return mix(c0, c1, t * 4.0);
  if (t < 0.5) return mix(c1, c2, (t - 0.25) * 4.0);
  if (t < 0.75) return mix(c2, c3, (t - 0.5) * 4.0);
  return mix(c3, c4, (t - 0.75) * 4.0);
}
vec4 bil(sampler2D s, vec2 q) {
  q = clamp(q, vec2(0.0), vec2(uN) - 1.001);
  vec2 b = floor(q); vec2 t = q - b; ivec2 i = ivec2(b);
  return mix(mix(texelFetch(s, i, 0), texelFetch(s, i + ivec2(1, 0), 0), t.x), mix(texelFetch(s, i + ivec2(0, 1), 0), texelFetch(s, i + ivec2(1, 1), 0), t.x), t.y);
}
void main() {
  vec2 q = uOrigin + gl_FragCoord.xy * uCPP;
  if (q.x < -0.5 || q.y < -0.5 || q.x > float(uN.x) - 0.5 || q.y > float(uN.y) - 0.5) { o = vec4(uBg, 1.0); return; }
  ivec2 c = ivec2(floor(q + 0.5));
  int t = int(texelFetch(uMask, c, 0).x + 0.5);
  if (t == 1 || t == 5) { o = vec4(uSolid, 1.0); return; }
  if (t == 2) { o = vec4(uSolid * 0.7, 1.0); return; }
  vec4 d0 = bil(uD0, q), d1 = bil(uD1, q);
  float dye = bil(uDye, q).x;
  vec3 col;
  if (uField == 5) {
    col = mix(vec3(0.04, 0.05, 0.08), vec3(0.95, 0.97, 1.0), clamp(dye, 0.0, 1.0));
  } else {
    float v = uField == 0 ? d0.x : uField == 1 ? d0.y : uField == 2 ? d0.z : uField == 3 ? d0.w : d1.x;
    float tt = uCmap == 0 ? (v - uRange.x) / (uRange.y - uRange.x)
      : v < uMid ? 0.5 * (v - uRange.x) / (uMid - uRange.x) : 0.5 + 0.5 * (v - uMid) / (uRange.y - uMid);
    col = uCmap == 0 ? viridis(tt) : diverging(tt);
    col = mix(col, vec3(1.0), clamp(dye, 0.0, 1.0) * uDyeAlpha);
  }
  o = vec4(col, 1.0);
}`;

export const VS_PARTICLES = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uP;
uniform int uPS;
uniform vec2 uOrigin, uCanvas;
uniform float uCPP, uSize;
out float vAge;
void main() {
  ivec2 k = ivec2(gl_VertexID % uPS, gl_VertexID / uPS);
  vec4 s = texelFetch(uP, k, 0);
  vec2 px = (s.xy - uOrigin) / uCPP;
  gl_Position = vec4(px / uCanvas * 2.0 - 1.0, 0.0, 1.0);
  gl_PointSize = uSize;
  vAge = s.z;
}`;

export const FS_PARTICLES_DRAW = `#version 300 es
precision highp float;
in float vAge;
uniform vec4 uColor;
out vec4 o;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float a = smoothstep(0.5, 0.2, length(d)) * uColor.a * clamp(vAge / 200.0, 0.0, 1.0);
  o = vec4(uColor.rgb * a, a);
}`;
