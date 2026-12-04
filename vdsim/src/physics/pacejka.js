// Magic Formula de Pacejka.
// Fuerzas puras: MF 5.2 reducida (sin desplazamientos horizontales/verticales ni camber)
// Deslizamiento combinado: funciones de peso Gxα, Gyκ de MF 5.2
// Presión: términos de MF 6.1 (dpi = (p - p0)/p0)
//
// Convención: entrada en valor absoluto; el signo lo aplica vehicle.js
//   κ = (ωR - Vx)/|Vx|   -> Fx = +MF(κ)
//   α = atan(Vy/|Vx|)    -> Fy = -MF(α)

const atan = Math.atan, sin = Math.sin, cos = Math.cos;

export function dpiOf(tp, pressureBar) { return (pressureBar - tp.p0) / tp.p0; }

/** Coeficiente de fricción lateral de pico para una carga y presión. */
export function muY(tp, Fz, dpi, scale = 1) {
  const dfz = (Fz - tp.Fz0) / tp.Fz0;
  return (tp.pDy1 + tp.pDy2 * dfz) * (1 + tp.ppy3 * dpi + tp.ppy4 * dpi * dpi) * scale;
}
/** Coeficiente de fricción longitudinal de pico. */
export function muX(tp, Fz, dpi, scale = 1) {
  const dfz = (Fz - tp.Fz0) / tp.Fz0;
  return (tp.pDx1 + tp.pDx2 * dfz) * (1 + tp.ppx3 * dpi + tp.ppx4 * dpi * dpi) * scale;
}
/** Rigidez de deriva Ky = dFy/dα en α = 0 [N/rad]. */
export function corneringStiffness(tp, Fz, dpi, lKy = 1) {
  if (Fz <= 0) return 0;
  return tp.pKy1 * tp.Fz0 * (1 + tp.ppy1 * dpi) * sin(2 * atan(Fz / (tp.pKy2 * tp.Fz0))) * lKy;
}
/** Rigidez longitudinal Kx = dFx/dκ en κ = 0 [N]. */
export function slipStiffness(tp, Fz, dpi) {
  if (Fz <= 0) return 0;
  const dfz = (Fz - tp.Fz0) / tp.Fz0;
  return Fz * (tp.pKx1 + tp.pKx2 * dfz) * (1 + tp.ppx1 * dpi);
}

/** MF básica: y = D sin(C atan(Bx - E(Bx - atan Bx))) y su derivada dy/dx. */
function mf(B, C, D, E, x, out) {
  const Bx = B * x;
  const phi = Bx - E * (Bx - atan(Bx));
  const ang = C * atan(phi);
  out.y = D * sin(ang);
  const dphi = B - E * (B - B / (1 + Bx * Bx));
  out.dy = D * cos(ang) * C / (1 + phi * phi) * dphi;
}

const _o = { y: 0, dy: 0 };

/**
 * Fuerzas del neumático con deslizamiento combinado.
 * @param tp     parámetros del neumático
 * @param Fz     carga vertical [N]
 * @param kappa  deslizamiento longitudinal (con signo)
 * @param alpha  ángulo de deriva [rad] (con signo)
 * @param dpi    incremento relativo de presión
 * @param muScale escala de adherencia de la superficie (1 asfalto, <1 hierba)
 * @param out    {Fx, Fy, dFxdk, Fx0, Fy0, Gxa, Gyk}
 * @param lKy    escala de rigidez de deriva (λKy), lKx escala de rigidez longitudinal (λKx)
 */
export function tyreForces(tp, Fz, kappa, alpha, dpi, muScale, out, lKy = 1, lKx = 1) {
  if (Fz <= 1) {
    out.Fx = 0; out.Fy = 0; out.dFxdk = 0; out.Fx0 = 0; out.Fy0 = 0; out.Gxa = 1; out.Gyk = 1;
    return out;
  }
  const dfz = (Fz - tp.Fz0) / tp.Fz0;
  const ak = Math.abs(kappa), aa = Math.abs(alpha);

  // --- longitudinal pura ---
  const mux = (tp.pDx1 + tp.pDx2 * dfz) * (1 + tp.ppx3 * dpi + tp.ppx4 * dpi * dpi) * muScale;
  const Dx = mux * Fz;
  const Cx = tp.pCx1;
  const Kx = Fz * (tp.pKx1 + tp.pKx2 * dfz) * (1 + tp.ppx1 * dpi) * lKx;
  const Bx = Kx / (Cx * Dx);
  mf(Bx, Cx, Dx, tp.pEx1, ak, _o);
  const Fx0 = _o.y, dFx0 = _o.dy;

  // --- lateral pura ---
  const muy = (tp.pDy1 + tp.pDy2 * dfz) * (1 + tp.ppy3 * dpi + tp.ppy4 * dpi * dpi) * muScale;
  const Dy = muy * Fz;
  const Cy = tp.pCy1;
  const Ky = tp.pKy1 * tp.Fz0 * (1 + tp.ppy1 * dpi) * sin(2 * atan(Fz / (tp.pKy2 * tp.Fz0))) * lKy;
  const By = Ky / (Cy * Dy);
  mf(By, Cy, Dy, tp.pEy1, aa, _o);
  const Fy0 = _o.y;

  // --- combinado (MF 5.2) ---
  const Bxa = tp.rBx1 * cos(atan(tp.rBx2 * ak));
  let Gxa = cos(tp.rCx1 * atan(Bxa * aa));
  if (Gxa < 0.02) Gxa = 0.02;
  const Byk = tp.rBy1 * cos(atan(tp.rBy2 * (aa - tp.rBy3)));
  let Gyk = cos(tp.rCy1 * atan(Byk * ak));
  if (Gyk < 0.02) Gyk = 0.02;

  const sk = kappa >= 0 ? 1 : -1, sa = alpha >= 0 ? 1 : -1;
  out.Fx = sk * Gxa * Fx0;
  out.Fy = -sa * Gyk * Fy0;
  out.dFxdk = Math.max(Gxa * dFx0, 0.02 * Kx);
  out.Fx0 = Fx0; out.Fy0 = Fy0; out.Gxa = Gxa; out.Gyk = Gyk;
  return out;
}

/** Ángulo de deriva de pico (búsqueda numérica) para una carga/presión. */
export function peakSlipAngle(tp, Fz, dpi) {
  const o = {};
  let best = 0, bestF = 0;
  for (let a = 0.005; a < 0.4; a += 0.0025) {
    tyreForces(tp, Fz, 0, a, dpi, 1, o);
    if (-o.Fy > bestF) { bestF = -o.Fy; best = a; }
  }
  return best;
}
/** Deslizamiento longitudinal de pico. */
export function peakSlipRatio(tp, Fz, dpi) {
  const o = {};
  let best = 0, bestF = 0;
  for (let k = 0.005; k < 0.5; k += 0.0025) {
    tyreForces(tp, Fz, k, 0, dpi, 1, o);
    if (o.Fx > bestF) { bestF = o.Fx; best = k; }
  }
  return best;
}
