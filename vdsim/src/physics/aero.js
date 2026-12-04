// Mapa aerodinámico por componentes.
// F = ½ ρ v² · ClA ; D = ½ ρ v² · CdA. Coeficientes dependientes de la altura de marcha y el rake.
//
// Componentes:
//   alerón delantero (FW): ClA(ángulo) con efecto suelo (más carga al bajar el morro)
//   alerón trasero  (RW): ClA(ángulo), resistencia inducida ∝ ClA²
//   suelo/difusor   (FL): ClA(altura efectiva, rake); pico a ~12 mm y pérdida (stall) por debajo
//   carrocería      (BD): solo resistencia
// El reparto a ejes se hace con momentos respecto a los ejes, incluido el momento de cabeceo de la resistencia.

import { wingAt, frontWingHeight } from '../../../shared/aerokit.js';

const clamp = (x, lo, hi) => (x < lo ? lo : x > hi ? hi : x);
const _w = {};

/** Factor del suelo vs altura efectiva h [mm]: 1 en el pico, cae linealmente al subir y cuadráticamente (stall) al bajar. */
export function floorHeightFactor(hmm, hp) {
  if (hmm >= hp) return Math.max(0.35, 1 - 0.0075 * (hmm - hp));
  const x = clamp((hp - hmm) / hp, 0, 1.5);
  return Math.max(0.30, 1 - 0.70 * x * x);
}

export function frontWingClA(pos) { return 0.50 + 0.10 * pos - 0.0025 * pos * pos; }
export function rearWingClA(pos) { return 0.40 + 0.11 * pos - 0.002 * pos * pos; }

/**
 * Coeficientes aerodinámicos instantáneos.
 * @param car  objeto construido por buildCar
 * @param rhF  altura delantera [m]
 * @param rhR  altura trasera [m]
 * @param out  objeto de salida
 */
export function aeroCoeffs(car, rhF, rhR, out = {}) {
  const p = car.p, ap = p.aero, s = car.setup;
  const { a, b, L } = p;

  // alerón delantero con efecto suelo (de serie, o el importado de AeroLab: shared/aerokit.js)
  const fixedH = car.flags.noRideHeightAero;     // solo para validación: mapa independiente de la altura
  const kit = s.aeroKit;
  let clFW, cdFW, clRW, cdRW;
  if (kit && kit.front) {
    wingAt(kit.front, fixedH || !kit.front.ground ? null : frontWingHeight(kit.front, rhF, rhR, ap.xFW / L, ap.rakeNominal), _w);
    clFW = _w.clA; cdFW = _w.cdA;
  } else {
    const gfw = fixedH ? 1 : 1 + 0.30 * clamp((0.030 - rhF) / 0.030, -0.6, 0.6);
    clFW = frontWingClA(s.frontWing) * gfw;
    cdFW = 0.03 + 0.05 * clFW * clFW;
  }

  // alerón trasero
  if (kit && kit.rear) { wingAt(kit.rear, null, _w); clRW = _w.clA; cdRW = _w.cdA; }
  else {
    clRW = rearWingClA(s.rearWing);
    cdRW = 0.10 + 0.13 * clRW * clRW;
  }

  // suelo
  const rake = rhR - rhF;
  const hEff = (0.65 * rhF + 0.35 * rhR) * 1000;           // mm
  const rakeGain = 1 + 3.0 * clamp(rake - ap.rakeNominal, -0.03, 0.03);
  const clFL = fixedH ? ap.floorClA : ap.floorClA * floorHeightFactor(hEff, ap.floorPeakH) * rakeGain;
  const cdFL = 0.04 + 0.02 * clFL;
  const xFL = ap.floorX + (fixedH ? 0 : 6.0 * clamp(rake - ap.rakeNominal, -0.03, 0.03));

  const cdBD = ap.cdaBody;

  // reparto a ejes: momento respecto al eje trasero (x medido desde el CdG, + adelante)
  const xFW = a + ap.xFW, xRW = -b - ap.xRW;
  const clA = clFW + clRW + clFL;
  const cdA = cdFW + cdRW + cdFL + cdBD;
  // momento de cabeceo de la resistencia (altura sobre el suelo)
  const mDrag = cdFW * ap.zFW + cdRW * ap.zRW + cdFL * ap.zFloor + cdBD * ap.zBody;
  let clFront = (clFW * (xFW + b) + clRW * (xRW + b) + clFL * (xFL + b)) / L - mDrag / L;
  if (car.flags.noDragPitch) clFront += mDrag / L;
  const clRear = clA - clFront;

  out.clFW = clFW; out.clRW = clRW; out.clFL = clFL;
  out.cdFW = cdFW; out.cdRW = cdRW; out.cdFL = cdFL; out.cdBD = cdBD;
  out.clA = clA; out.cdA = cdA; out.clFront = clFront; out.clRear = clRear;
  out.balance = clA > 0 ? clFront / clA : 0.5;
  out.efficiency = clA / cdA;
  out.hEff = hEff; out.rake = rake;
  return out;
}
