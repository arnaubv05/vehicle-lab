// Perfiles NACA de 4 dígitos (mpxx): espesor, línea media, coordenadas y α0 de perfil delgado.

export function parseNaca(code) {
  const s = String(code).trim().replace(/^naca\s*/i, '');
  if (!/^\d{4}$/.test(s)) throw new Error(`Código NACA no válido: ${code}`);
  return { m: +s[0] / 100, p: +s[1] / 10, t: +s.slice(2) / 100, code: s };
}

/** Semiespesor (borde de salida cerrado, a4 = −0.1036). */
export function thickness(t, x) {
  return 5 * t * (0.2969 * Math.sqrt(x) - 0.1260 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4);
}

/** Línea media yc y pendiente dyc/dx. */
export function camber(m, p, x) {
  if (m === 0 || p === 0) return { yc: 0, dyc: 0 };
  if (x < p) return { yc: m / (p * p) * (2 * p * x - x * x), dyc: 2 * m / (p * p) * (p - x) };
  return { yc: m / ((1 - p) ** 2) * (1 - 2 * p + 2 * p * x - x * x), dyc: 2 * m / ((1 - p) ** 2) * (p - x) };
}

/**
 * Contorno cerrado en coordenadas de cuerda (0..1), sentido antihorario:
 * TE → extradós → LE → intradós → TE. Devuelve también, por punto, el lado (+1 extradós,
 * −1 intradós) y la x/c (para el Cp).
 */
export function nacaContour(code, n = 120) {
  const { m, p, t } = parseNaca(code);
  const xs = [];
  for (let i = 0; i <= n; i++) xs.push(0.5 * (1 - Math.cos(Math.PI * i / n))); // coseno
  const up = [], lo = [];
  for (const x of xs) {
    const yt = thickness(t, x);
    const { yc, dyc } = camber(m, p, x);
    const th = Math.atan(dyc);
    up.push([x - yt * Math.sin(th), yc + yt * Math.cos(th)]);
    lo.push([x + yt * Math.sin(th), yc - yt * Math.cos(th)]);
  }
  // antihorario: extradós de TE a LE, intradós de LE a TE
  const pts = [], side = [], xc = [];
  for (let i = n; i >= 0; i--) { pts.push(up[i]); side.push(1); xc.push(xs[i]); }
  for (let i = 1; i < n; i++) { pts.push(lo[i]); side.push(-1); xc.push(xs[i]); }
  return { pts, side, xc };
}

/** Ángulo de sustentación nula de la teoría de perfil delgado (rad): α0 = −1/π ∫ dyc/dx (cosθ − 1) dθ. */
export function alpha0(code) {
  const { m, p } = parseNaca(code);
  const N = 2000;
  let s = 0;
  for (let k = 0; k < N; k++) {
    const th = (k + 0.5) * Math.PI / N;
    const x = 0.5 * (1 - Math.cos(th));
    s += camber(m, p, x).dyc * (Math.cos(th) - 1);
  }
  return -s * (Math.PI / N) / Math.PI;
}

/** Coeficiente de momento en c/4 de la teoría de perfil delgado: Cm = π/4 (A2 − A1). */
export function cmQuarterThin(code) {
  const { m, p } = parseNaca(code);
  const N = 2000;
  let a1 = 0, a2 = 0;
  for (let k = 0; k < N; k++) {
    const th = (k + 0.5) * Math.PI / N;
    const d = camber(m, p, 0.5 * (1 - Math.cos(th))).dyc;
    a1 += d * Math.cos(th); a2 += d * Math.cos(2 * th);
  }
  a1 *= 2 / N; a2 *= 2 / N;
  return Math.PI / 4 * (a2 - a1);
}
