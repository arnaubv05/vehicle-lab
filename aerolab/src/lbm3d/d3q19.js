// Red D3Q19: 19 velocidades discretas. Los pares opuestos van seguidos (1↔2, 3↔4, …, 17↔18).
// Ejes del túnel: x en el sentido del flujo, y lateral, z arriba. Índice de celda: x + nx·(y + ny·z).
export const Q = 19;
export const CX = [0, 1, -1, 0, 0, 0, 0, 1, -1, 1, -1, 1, -1, 1, -1, 0, 0, 0, 0];
export const CY = [0, 0, 0, 1, -1, 0, 0, 1, -1, -1, 1, 0, 0, 0, 0, 1, -1, 1, -1];
export const CZ = [0, 0, 0, 0, 0, 1, -1, 0, 0, 0, 0, 1, -1, -1, 1, 1, -1, -1, 1];
export const W = [1 / 3, ...Array(6).fill(1 / 18), ...Array(12).fill(1 / 36)];
export const OPP = CX.map((_, q) => (q === 0 ? 0 : q % 2 ? q + 1 : q - 1));
const find = (x, y, z) => CX.findIndex((_, q) => CX[q] === x && CY[q] === y && CZ[q] === z);
/** Reflexión especular: misma velocidad con la componente y (o z) cambiada de signo (simetría / pared deslizante). */
export const MX = CX.map((_, q) => find(-CX[q], CY[q], CZ[q]));
export const MY = CX.map((_, q) => find(CX[q], -CY[q], CZ[q]));
export const MZ = CX.map((_, q) => find(CX[q], CY[q], -CZ[q]));

/** Tipos de celda. */
export const FLAG = { FLUID: 0, SOLID: 1, INLET: 2, OUTLET: 3 };
/** Suelo: 0 = deslizante (sin suelo), 1 = fijo, 2 = móvil a la velocidad del aire. */
export const GROUND = { SLIP: 0, FIXED: 1, MOVING: 2 };

export function feq3(q, rho, ux, uy, uz) {
  const cu = CX[q] * ux + CY[q] * uy + CZ[q] * uz;
  return W[q] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * (ux * ux + uy * uy + uz * uz));
}
