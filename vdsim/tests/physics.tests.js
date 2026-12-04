// Batería de validación de la física. Se ejecuta en Node (tests/run-node.mjs) y en el navegador (tests.html).
// Cada test devuelve una lista de comprobaciones {label, measured, expected, tol, pass}.

import { G, RHO } from '../src/physics/params.js';
import { buildCar, defaultSetup } from '../src/physics/setup.js';
import { Vehicle, FLAT_ENV } from '../src/physics/vehicle.js';
import { tyreForces, muY, muX, corneringStiffness, dpiOf } from '../src/physics/pacejka.js';
import { aeroCoeffs } from '../src/physics/aero.js';
import { QSS } from '../src/physics/qss.js';
import { Path } from '../src/ai/racingline.js';
import { Autopilot } from '../src/ai/autopilot.js';
import { Track } from '../src/track/track.js';
import { computeRacingLine } from '../src/ai/racingline.js';
import { runFlyingLap, DT } from '../src/sim/simulation.js';
import { FEATURE_TESTS } from './features.tests.js';
import { LAB_TESTS } from './labs.tests.js';

const DEG = 180 / Math.PI;

function chk(label, measured, expected, tolRel, unit = '', tolAbs = 0) {
  const err = Math.abs(measured - expected);
  const tol = Math.max(Math.abs(expected) * tolRel, tolAbs);
  return { label, measured, expected, tol, unit, pass: Number.isFinite(measured) && err <= tol };
}
function chkTrue(label, cond, detail = '') { return { label, measured: detail, expected: 'verdadero', pass: !!cond, bool: true }; }

// ---------- utilidades de maniobra ----------
function circlePath(R, n = 720) {
  const x = new Float64Array(n), y = new Float64Array(n);
  for (let i = 0; i < n; i++) { const th = 2 * Math.PI * i / n; x[i] = R * Math.sin(th); y[i] = R * (1 - Math.cos(th)); }
  return new Path(x, y);
}

/**
 * Skidpad de radio R con velocidad en rampa lenta. Devuelve el máximo ay sostenido
 * mientras el coche mantiene el círculo (|e| < 1 m, |β| < 8°) y el estado en ese instante.
 */
function skidpad(car, R, vStart, vEnd, rate = 0.12) {
  const path = circlePath(R);
  const veh = new Vehicle(car);
  const ap = new Autopilot(path, car, { push: 1 });
  veh.reset(0, 0, 0, vStart);
  const vRef = new Float64Array(path.N);
  ap.vRef = vRef;
  let ayF = 0, best = null;
  const T = (vEnd - vStart) / rate + 6;
  for (let k = 0; k < T / DT; k++) {
    const t = k * DT;
    vRef.fill(Math.min(vEnd, vStart + rate * Math.max(0, t - 3)));
    const inp = ap.update(veh, DT);
    veh.step(DT, inp, FLAT_ENV);
    ayF += (veh.ay - ayF) * DT / 0.4;
    if (t > 4 && Math.abs(ap.err) < 1.0 && Math.abs(veh.beta) < 0.14 && (!best || ayF > best.ay)) {
      best = { ay: ayF, v: veh.speed, downF: veh.downF, downR: veh.downR, Fz: Array.from(veh.Fz),
        FxRear: veh.FxW[2] + veh.FxW[3], steer: veh.steer, t };
    }
  }
  return best;
}

/** Skidpad a velocidad constante: estado estacionario. */
function skidpadSteady(car, R, v, T = 8) {
  const path = circlePath(R);
  const veh = new Vehicle(car);
  const ap = new Autopilot(path, car, { push: 1 });
  veh.reset(0, 0, 0, v);
  ap.vRef = new Float64Array(path.N).fill(v);
  for (let k = 0; k < T / DT; k++) veh.step(DT, ap.update(veh, DT), FLAT_ENV);
  return veh;
}

// ---------- tests ----------
export const TESTS = [
  {
    name: 'Neumático: Magic Formula pura y combinada',
    run() {
      const car = buildCar(defaultSetup()), tp = car.tyre, o = {};
      const Fz = 3000, out = [];
      let pk = 0;
      for (let a = 0; a < 0.4; a += 0.0005) { tyreForces(tp, Fz, 0, a, 0, 1, o); pk = Math.max(pk, -o.Fy); }
      out.push(chk('Fy pico = μy·Fz (Fz = 3 kN)', pk, muY(tp, Fz, 0) * Fz, 0.002, 'N'));
      let pkx = 0;
      for (let k = 0; k < 0.5; k += 0.0005) { tyreForces(tp, Fz, k, 0, 0, 1, o); pkx = Math.max(pkx, o.Fx); }
      out.push(chk('Fx pico = μx·Fz', pkx, muX(tp, Fz, 0) * Fz, 0.002, 'N'));
      const da = 1e-5; tyreForces(tp, Fz, 0, da, 0, 1, o);
      out.push(chk('Pendiente en el origen = Ky', -o.Fy / da, corneringStiffness(tp, Fz, 0), 0.005, 'N/rad'));
      tyreForces(tp, Fz, 0, 0.06, 0, 1, o); const fy0 = -o.Fy;
      tyreForces(tp, Fz, 0.08, 0.06, 0, 1, o); const fy1 = -o.Fy;
      out.push(chkTrue('Combinado: κ = 8 % reduce Fy', fy1 < 0.93 * fy0, `${fy0.toFixed(0)} → ${fy1.toFixed(0)} N`));
      tyreForces(tp, Fz, -1, 0.06, 0, 1, o);
      out.push(chkTrue('Rueda bloqueada: Fy casi nula', Math.abs(o.Fy) < 0.15 * fy0, `${(-o.Fy).toFixed(0)} N`));
      // sensibilidad a la carga: μ cae con Fz
      out.push(chkTrue('Sensibilidad a la carga: μ(6 kN) < μ(3 kN)', muY(tp, 6000, 0) < muY(tp, 3000, 0),
        `${muY(tp, 3000, 0).toFixed(3)} → ${muY(tp, 6000, 0).toFixed(3)}`));
      // presión con óptimo
      const mu = p => muY(tp, 3000, dpiOf(tp, p));
      out.push(chkTrue('Presión: óptimo de μ entre 1.4 y 1.7 bar', mu(1.55) > mu(1.30) && mu(1.55) > mu(2.0),
        `μ(1.30)=${mu(1.3).toFixed(3)}  μ(1.55)=${mu(1.55).toFixed(3)}  μ(2.00)=${mu(2.0).toFixed(3)}`));
      return out;
    },
  },
  {
    name: 'Aerodinámica: ∝ v², altura de marcha y balance',
    run() {
      const out = [];
      const car = buildCar(defaultSetup());
      const ae = aeroCoeffs(car, 0.025, 0.05);
      const F = v => 0.5 * RHO * v * v * ae.clA;
      out.push(chk('Downforce(2v)/Downforce(v) a altura fija', F(70) / F(35), 4, 1e-9));
      const q = new QSS(car);
      const r = q.aeroAt(70).Ff + q.aeroAt(70).Fr, r2 = q.aeroAt(35).Ff + q.aeroAt(35).Fr;
      out.push(chkTrue('Con altura de equilibrio: ratio ligeramente ≠ 4 (efecto suelo)', Math.abs(r / r2 - 4) < 0.6, (r / r2).toFixed(3)));
      const c15 = aeroCoeffs(car, 0.015, 0.045).clA, c35 = aeroCoeffs(car, 0.035, 0.065).clA;
      out.push(chkTrue('Bajar la altura aumenta ClA (15 mm > 35 mm)', c15 > c35, `${c35.toFixed(3)} → ${c15.toFixed(3)} m²`));
      const fPeak = aeroCoeffs(car, 0.010, 0.016), fLow = aeroCoeffs(car, 0.0, 0.004);
      out.push(chkTrue('Por debajo del pico (~12 mm) el suelo entra en pérdida', fLow.clFL < 0.85 * fPeak.clFL && fLow.clA < fPeak.clA,
        `suelo ${fPeak.clFL.toFixed(3)} → ${fLow.clFL.toFixed(3)} m² (h_ef ${fPeak.hEff.toFixed(1)} → ${fLow.hEff.toFixed(1)} mm)`));
      const base = q.aeroAt(60);
      const qf = new QSS(buildCar({ ...defaultSetup(), frontWing: 10 })).aeroAt(60);
      const qr = new QSS(buildCar({ ...defaultSetup(), rearWing: 12 })).aeroAt(60);
      out.push(chkTrue('Más alerón delantero → balance hacia delante', qf.balance > base.balance + 0.02, `${(base.balance * 100).toFixed(1)} → ${(qf.balance * 100).toFixed(1)} %`));
      out.push(chkTrue('Más alerón trasero → balance hacia atrás y más CdA', qr.balance < base.balance - 0.02 && qr.cdA > base.cdA, `bal ${(qr.balance * 100).toFixed(1)} %, CdA ${base.cdA.toFixed(3)} → ${qr.cdA.toFixed(3)}`));
      return out;
    },
  },
  {
    name: 'Equilibrio estático y coche parado',
    run() {
      const car = buildCar(defaultSetup()), p = car.p;
      const veh = new Vehicle(car);
      veh.reset(0, 0, 0, 0);
      for (let k = 0; k < 3000; k++) veh.step(DT, { steer: 0, throttle: 0, brake: 0.3 });
      const sum = veh.Fz.reduce((a, b) => a + b, 0);
      return [
        chk('ΣFz = m·g', sum, p.m * G, 0.002, 'N'),
        chk('Reparto delantero = b/L', (veh.Fz[0] + veh.Fz[1]) / sum, p.b / p.L, 0.003),
        chk('Altura delantera estática = setup', veh.rhF * 1000, car.setup.rideF, 0, 'mm', 0.05),
        chk('Altura trasera estática = setup', veh.rhR * 1000, car.setup.rideR, 0, 'mm', 0.05),
        chk('El coche no se desplaza en 3 s', Math.hypot(veh.x, veh.y) * 1000, 0, 0, 'mm', 1),
      ];
    },
  },
  {
    name: 'Transferencia longitudinal en frenada estacionaria (ΔFz = m·ax·h/L)',
    run() {
      const car = buildCar(defaultSetup()), p = car.p;
      const veh = new Vehicle(car);
      veh.reset(0, 0, 0, 40);
      for (let k = 0; k < 1200; k++) veh.step(DT, { steer: 0, throttle: 0, brake: 0.35 });
      const front = veh.Fz[0] + veh.Fz[1];
      const dMeas = front - (car.Fz0[0] + car.Fz0[1]) - veh.downF;
      const dExp = -p.m * veh.ax * p.hcg / p.L;
      return [chk(`ΔFz delantera a ${(veh.ax / G).toFixed(2)} g`, dMeas, dExp, 0.03, 'N')];
    },
  },
  {
    name: 'Velocidad punta = potencia / drag',
    run() {
      const P = 400e3;
      const car = buildCar(defaultSetup(), { flags: { noRideHeightAero: true } });
      car.p.engine = { ...car.p.engine, constantPower: P };
      const veh = new Vehicle(car);
      veh.reset(0, 0, 0, 60);
      for (let k = 0; k < 90000; k++) veh.step(DT, { steer: 0, throttle: 1, brake: 0 });
      const ae = aeroCoeffs(car, 0.02, 0.05);
      const crr = car.crr[0];
      // P·η = (½ρ CdA v² + Crr (m g + ½ρ ClA v²)) v  → bisección
      let lo = 10, hi = 150;
      for (let i = 0; i < 80; i++) {
        const v = (lo + hi) / 2, q = 0.5 * RHO * v * v;
        if (P * car.p.driveEff > (q * ae.cdA + crr * (car.p.m * G + q * ae.clA)) * v) lo = v; else hi = v;
      }
      const car2 = buildCar(defaultSetup());
      const veh2 = new Vehicle(car2);
      veh2.reset(0, 0, 0, 60);
      for (let k = 0; k < 70000; k++) veh2.step(DT, { steer: 0, throttle: 1, brake: 0 });
      return [
        chk('Motor de potencia constante (400 kW): v_max dinámica vs analítica', veh.u * 3.6, lo * 3.6, 0.01, 'km/h'),
        chk('Coche completo: v_max dinámica vs equilibrio QSS (curva de par real)', veh2.u * 3.6, new QSS(car2).topSpeed() * 3.6, 0.01, 'km/h'),
      ];
    },
  },
  {
    name: 'Skidpad: ay máx. = μ y carga aerodinámica (neumático sin sensibilidad a la carga)',
    run() {
      const out = [];
      // (con R = 150 m el coche queda limitado por potencia antes que por adherencia)
      for (const [R, v0, v1] of [[40, 24, 34], [100, 45, 70]]) {
        // diferencial abierto: sin momento de guiñada por reparto de tracción (condición clásica de skidpad)
        const car = buildCar({ ...defaultSetup(), diffPower: 0, diffCoast: 0, diffPreload: 0 }, {
          tyre: { pDy2: 0, pDx2: 0 },
          params: { tyreAxle: { front: { lMu: 1, lKy: 1, lKx: 1 }, rear: { lMu: 1, lKy: 1.25, lKx: 1.15 } } },
        });
        const p = car.p, m = p.m, mu = car.tyre.pDy1, mux = car.tyre.pDx1;
        const b = skidpad(car, R, v0, v1);
        const FzF = m * G * p.b / p.L + b.downF, FzR = m * G * p.a / p.L + b.downR;
        const capR = mu * FzR * Math.sqrt(Math.max(0, 1 - (b.FxRear / (mux * FzR)) ** 2));
        const ayExp = Math.min(mu * FzF * Math.cos(b.steer) / (m * p.b / p.L), capR / (m * p.a / p.L));
        const ayNoAero = mu * G;
        out.push(chk(`R = ${R} m (v = ${(b.v * 3.6).toFixed(0)} km/h, downforce ${(b.downF + b.downR).toFixed(0)} N)`, b.ay / G, ayExp / G, 0.05, 'g'));
        out.push(chkTrue(`R = ${R} m: la carga aero eleva ay por encima de μ·g = ${(ayNoAero / G).toFixed(2)} g`, b.ay > ayNoAero, `${(b.ay / G).toFixed(2)} g`));
      }
      return out;
    },
  },
  {
    name: 'Skidpad con neumático real: dinámica vs modelo cuasi-estático',
    run() {
      const car = buildCar(defaultSetup());
      const b = skidpad(car, 80, 30, 46);
      const qss = new QSS(car).ayMax(b.v);
      return [chk(`R = 80 m, ${(b.v * 3.6).toFixed(0)} km/h`, b.ay / G, qss.ay / G, 0.06, 'g')];
    },
  },
  {
    name: 'Transferencia lateral total = m·ay·h (estado estacionario)',
    run() {
      const car = buildCar(defaultSetup()), p = car.p;
      const veh = skidpadSteady(car, 60, 24);
      const dF = (veh.Fz[1] - veh.Fz[0]) / 2, dR = (veh.Fz[3] - veh.Fz[2]) / 2;   // curva a izquierdas: exterior = derecha
      return [chk(`ΔFz_del·t_del + ΔFz_tras·t_tras a ${(veh.ay / G).toFixed(2)} g`, dF * p.tf + dR * p.tr, p.m * veh.ay * p.hcg, 0.03, 'N·m')];
    },
  },
  {
    name: 'Barra delantera más rígida → más LLTD delantera → subviraje',
    run() {
      const soft = buildCar({ ...defaultSetup(), arbF: 0 }), stiff = buildCar({ ...defaultSetup(), arbF: 400 });
      const share = car => {
        const veh = skidpadSteady(car, 60, 24);
        const dF = (veh.Fz[1] - veh.Fz[0]) / 2 * car.p.tf, dR = (veh.Fz[3] - veh.Fz[2]) / 2 * car.p.tr;
        return dF / (dF + dR);
      };
      const s0 = share(soft), s1 = share(stiff);
      const q0 = new QSS(soft), q1 = new QSS(stiff);
      const k0 = q0.understeerGradient(25).Kus, k1 = q1.understeerGradient(25).Kus;
      const m0 = q0.ayMax(25).balance, m1 = q1.ayMax(25).balance;
      return [
        chkTrue('LLTD delantera medida en skidpad aumenta', s1 > s0 + 0.03, `${(s0 * 100).toFixed(1)} % → ${(s1 * 100).toFixed(1)} %`),
        chk('LLTD dinámica (barra 400) vs QSS', s1, q1.report().lltd, 0.04),
        chkTrue('Gradiente de subviraje K_us aumenta', k1 > k0, `${k0.toFixed(3)} → ${k1.toFixed(3)} °/g`),
        chkTrue('Balance en el límite se desplaza hacia subviraje', m1 > m0, `${m0.toFixed(3)} → ${m1.toFixed(3)}`),
      ];
    },
  },
  {
    name: 'Frenada máxima y reparto de frenada',
    run() {
      const out = [];
      const base = buildCar(defaultSetup());
      const ideal = new QSS(base).brakeMax(200 / 3.6).idealBias;
      const car = buildCar({ ...defaultSetup(), brakeBias: Math.round(ideal * 2) / 2 });
      const veh = new Vehicle(car);
      veh.reset(0, 0, 0, 270 / 3.6);
      let pedal = 0, best = null;
      for (let k = 0; k < 4000; k++) {
        const kmin = Math.min(...veh.kappa);
        pedal = kmin < -0.10 ? pedal * 0.995 : Math.min(1, pedal + 0.004);
        veh.step(DT, { steer: 0, throttle: 0, brake: pedal });
        if (veh.u < 200 / 3.6 && !best) {
          const tp = car.tyre;
          const cap = [0, 1, 2, 3].reduce((s, i) => s + muX(tp, veh.Fz[i], car.dpi[i], car.lMu[i]) * veh.Fz[i], 0);
          best = { ax: -veh.ax, exp: (cap + veh.drag) / car.p.m };
        }
      }
      out.push(chk(`Deceleración a 200 km/h (reparto ideal ${car.setup.brakeBias} %) = (Σμx·Fz + D)/m`, best.ax / G, best.exp / G, 0.06, 'g'));
      const lockFirst = bias => {
        const c = buildCar({ ...defaultSetup(), brakeBias: bias }), v = new Vehicle(c);
        v.reset(0, 0, 0, 60);
        for (let k = 0; k < 4000; k++) {
          v.step(DT, { steer: 0, throttle: 0, brake: Math.min(1, k / 2000) });   // rampa lenta: cuasi-estático
          // inicio de bloqueo: deslizamiento claramente más allá del pico (κ_pico ≈ −0.11)
          const f = Math.min(v.kappa[0], v.kappa[1]) < -0.2, r = Math.min(v.kappa[2], v.kappa[3]) < -0.2;
          if (f || r) return f && !r ? 'delantero' : r && !f ? 'trasero' : 'ambos';
        }
        return 'ninguno';
      };
      const a = lockFirst(70), b = lockFirst(50);
      out.push(chkTrue('Reparto 70 % del. → bloquea primero el eje delantero', a === 'delantero', a));
      out.push(chkTrue('Reparto 50 % del. → bloquea primero el eje trasero', b === 'trasero', b));
      return out;
    },
  },
  {
    name: 'Determinismo del integrador a paso fijo',
    run() {
      const go = () => {
        const v = new Vehicle(buildCar(defaultSetup()));
        v.reset(0, 0, 0, 30);
        for (let k = 0; k < 5000; k++) v.step(DT, { steer: 0.05 * Math.sin(k * 0.002), throttle: 0.6, brake: 0 });
        return [v.x, v.y, v.psi, v.u];
      };
      const a = go(), b = go();
      return [chkTrue('Dos ejecuciones idénticas dan el mismo estado', a.every((x, i) => x === b[i]), a.map(x => x.toFixed(6)).join(', '))];
    },
  },
  {
    name: 'Vuelta lanzada con piloto automático en Barcelona-Catalunya',
    run() {
      const track = Track.catalunya();
      const line = computeRacingLine(track);
      const r = runFlyingLap(track, line, defaultSetup());
      return [
        chkTrue('Vuelta válida, sin trompo', r.valid, r.reason),
        chk('Tiempo plausible para un monoplaza de fórmula (≈ 1:27)', r.time, 87.5, 0.06, 's'),
      ];
    },
  },
  // funciones añadidas: piloto por curva, trazada editada, silueta / límites de pista y sonido V12
  ...FEATURE_TESTS,
  // prácticas guiadas: motor y recorrido completo de las 5 prácticas
  ...LAB_TESTS,
];

export function runAll(filter) {
  const results = [];
  for (const t of TESTS) {
    if (filter && !t.name.toLowerCase().includes(filter.toLowerCase())) continue;
    const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
    let checks;
    try { checks = t.run(); } catch (e) { checks = [{ label: 'excepción', measured: String(e && e.stack || e), expected: '-', pass: false, bool: true }]; }
    const ms = (typeof performance !== 'undefined' ? performance : Date).now() - t0;
    results.push({ name: t.name, checks, pass: checks.every(c => c.pass), ms });
  }
  return results;
}
