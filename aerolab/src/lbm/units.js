// Conversión unidades de red ↔ SI por semejanza dinámica.
// La red trabaja con U_red (Ma = U_red·√3) y una longitud de referencia de Lcells celdas.
// El Re simulado lo fija la viscosidad de red; el Re físico, el aire real.

export const AIR = { rho: 1.204, nu: 1.516e-5 }; // 20 °C, 1 atm

export function latticeParams({ Uphys, Lphys, Lcells, Ulat = 0.08, ReSim, rho = AIR.rho, nu = AIR.nu }) {
  const nuLat = Ulat * Lcells / ReSim;
  const tau0 = 0.5 + 3 * nuLat;
  const dx = Lphys / Lcells;              // m por celda
  const dt = dx * Ulat / Uphys;           // s por paso
  const q = 0.5 * rho * Uphys * Uphys;    // presión dinámica (Pa)
  return {
    Uphys, Lphys, Lcells, Ulat, ReSim, tau0, nuLat, dx, dt, q, rho, nu,
    RePhys: Uphys * Lphys / nu,
    Ma: Ulat * Math.sqrt(3),
    MaPhys: Uphys / 343,
    velScale: Uphys / Ulat,               // m/s por unidad de red
    /** Fuerza de red (por unidad de profundidad) → coeficiente. */
    coef: F => F / (0.5 * Ulat * Ulat * Lcells),
    /** Momento de red → coeficiente (respecto a L²). */
    coefM: M => M / (0.5 * Ulat * Ulat * Lcells * Lcells),
    /** ρ de red → Cp. */
    cp: r => (r - 1) / 3 / (0.5 * Ulat * Ulat),
    /** Frecuencia en pasos⁻¹ → Hz. */
    hz: fLat => fLat / dt,
    /** Pasos para que el flujo recorra n longitudes de referencia. */
    stepsFor: n => Math.round(n * Lcells / Ulat),
  };
}

export function fmtSI(v, unit, digits = 3) {
  if (!Number.isFinite(v)) return '—';
  const a = Math.abs(v);
  const pre = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ']];
  for (const [s, p] of pre) if (a >= s || s === 1e-6) return `${(v / s).toPrecision(digits)} ${p}${unit}`;
  return `${v} ${unit}`;
}

export function fmtRe(re) {
  if (!Number.isFinite(re)) return '—';
  const e = Math.floor(Math.log10(re));
  const m = re / 10 ** e;
  return e < 4 ? Math.round(re).toLocaleString('es-ES') : `${m.toFixed(1)}·10${sup(e)}`;
}
const SUP = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '-': '⁻' };
const sup = n => String(n).split('').map(c => SUP[c]).join('');
