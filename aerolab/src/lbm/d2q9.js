// Red D2Q9: velocidades discretas, pesos y opuestos.
//   6 2 5
//   3 0 1
//   7 4 8
export const CX = [0, 1, 0, -1, 0, 1, -1, -1, 1];
export const CY = [0, 0, 1, 0, -1, 1, 1, -1, -1];
export const W = [4 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 9, 1 / 36, 1 / 36, 1 / 36, 1 / 36];
export const OPP = [0, 3, 4, 1, 2, 7, 8, 5, 6];
export const CS2 = 1 / 3;

/** Tipos de celda (canal R de la máscara). */
export const CELL = {
  FLUID: 0,
  BODY: 1,      // sólido medido (fuerzas), bounce-back
  WALL: 2,      // sólido no medido (suelo, paredes), bounce-back con velocidad
  DIRICHLET: 3, // equilibrio impuesto a velocidad (entrada / campo libre)
  OUTLET: 4,    // gradiente nulo (copia de la columna anterior)
  BODY2: 5,     // segundo elemento medido (flap): su fuerza vertical se separa
};
export const isSolid = t => t === CELL.BODY || t === CELL.WALL || t === CELL.BODY2;
export const isBody = t => t === CELL.BODY || t === CELL.BODY2;

/** Equilibrio de 2.º orden. */
export function feq(i, rho, ux, uy) {
  const cu = CX[i] * ux + CY[i] * uy;
  return W[i] * rho * (1 + 3 * cu + 4.5 * cu * cu - 1.5 * (ux * ux + uy * uy));
}
