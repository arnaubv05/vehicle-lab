// Parámetros base del vehículo: monoplaza tipo fórmula (orden de magnitud F2).
// Todas las unidades en SI salvo que se indique lo contrario.

export const G = 9.81;
export const RHO = 1.20; // densidad del aire [kg/m^3] (Barcelona, ~25 °C, 165 m)

export function baseParams() {
  const L = 3.10;               // batalla [m]
  const weightFront = 0.45;     // reparto estático de peso delante
  return {
    // --- masas e inercias ---
    m: 755,                     // masa total con piloto [kg]
    mu: [32, 32, 36, 36],       // masa no suspendida por esquina [kg] (FL, FR, RL, RR)
    Iz: 950,                    // inercia de guiñada [kg m^2]
    Ixx: 180,                   // inercia de balanceo masa suspendida [kg m^2]
    Iyy: 700,                   // inercia de cabeceo masa suspendida [kg m^2]
    // --- geometría ---
    L,
    a: L * (1 - weightFront),   // CdG -> eje delantero [m]
    b: L * weightFront,         // CdG -> eje trasero [m]
    hcg: 0.30,                  // altura del CdG [m]
    tf: 1.60, tr: 1.55,         // vías [m]
    hrcF: 0.030, hrcR: 0.060,   // alturas de centros de balanceo [m]
    antiDive: 0.25, antiSquat: 0.20,
    zeta: 0.55,                 // coeficiente de amortiguamiento (fijo) de cada esquina
    // --- ruedas ---
    R: [0.330, 0.330, 0.340, 0.340],   // radio bajo carga [m]
    Iw: [0.9, 0.9, 1.2, 1.2],          // inercia de rueda [kg m^2]
    kt0: 300000,                // rigidez vertical del neumático a presión nominal [N/m]
    ct: 250,                    // amortiguamiento vertical del neumático [N s/m]
    // --- dirección / frenos ---
    maxSteer: 0.30,             // ángulo máximo de rueda [rad]
    steerRate: 1.6,             // velocidad máxima de giro de rueda [rad/s]
    brakeTorqueMax: 12500,      // par de freno total con pedal al 100 % [N m]
    // --- motor y transmisión ---
    engine: {
      rpm:    [1500, 3000, 5000, 6500, 7500, 8500, 9000, 10000, 10500, 11000],
      torque: [ 280,  360,  470,  535,  545,  520,  490,   430,   390,     0],
      idle: 3000, limiter: 10700, upshift: 10350,
      inertia: 0.10,            // inercia de motor + embrague [kg m^2]
      brakeTorque: 60,          // freno motor a régimen máximo [N m]
    },
    gears: [3.20, 2.45, 1.98, 1.66, 1.44, 1.28],
    finalDrive: 3.30,
    driveEff: 0.92,
    shiftTime: 0.05,            // corte de par durante el cambio [s]
    diffStiffness: 500,         // rigidez numérica del acoplamiento del LSD [N m / (rad/s)]
    // --- neumático por eje (el trasero es más ancho): factores de escala tipo λ de la MF ---
    tyreAxle: { front: { lMu: 1.0, lKy: 1.0, lKx: 1.0 }, rear: { lMu: 1.04, lKy: 1.25, lKx: 1.15 } },
    // --- fondo plano ---
    plankK: 2.0e6, plankC: 8000, plankMu: 0.45,
    // --- aerodinámica (ver aero.js) ---
    aero: {
      xFW: 0.85,                // alerón delantero por delante del eje delantero [m]
      xRW: 0.65,                // alerón trasero por detrás del eje trasero [m]
      zRW: 0.85, zBody: 0.35, zFloor: 0.05, zFW: 0.10, // alturas de aplicación de la resistencia [m]
      cdaBody: 0.70,
      floorClA: 1.75,           // ClA del suelo a la altura óptima
      floorPeakH: 12,           // altura efectiva óptima del suelo [mm]
      floorX: -0.12,          // centro de presiones del suelo respecto al CdG [m] (rake nominal)
      rakeNominal: 0.030,
    },
  };
}

// Magic Formula del neumático slick (ver pacejka.js para la formulación)
export function baseTyre() {
  return {
    Fz0: 3000,          // carga nominal [N]
    p0: 1.60,           // presión nominal en caliente [bar]
    // longitudinal
    pCx1: 1.60, pDx1: 1.80, pDx2: -0.12, pEx1: 0.0, pKx1: 40.0, pKx2: -2.0,
    // lateral
    pCy1: 1.45, pDy1: 1.75, pDy2: -0.15, pEy1: -0.30, pKy1: 50.0, pKy2: 2.2,
    // deslizamiento combinado (MF 5.2)
    rBx1: 12.35, rBx2: 10.77, rCx1: 1.09,
    rBy1: 6.46, rBy2: 4.20, rBy3: 0.0, rCy1: 1.08,
    // presión (estructura MF 6.1)
    ppx1: 0.30, ppx3: -0.054, ppx4: -0.90,
    ppy1: 0.35, ppy3: -0.054, ppy4: -0.90,
    ppz1: 0.80,         // rigidez vertical: kt = kt0 (1 + ppz1 dpi)
    crr0: 0.012, crrP: -0.40,  // resistencia a la rodadura: crr = crr0 (1 + crrP dpi)
    sigmaY: 0.35,       // longitud de relajación lateral [m]
  };
}
