// Motor, caja de cambios y diferencial autoblocante.

export const RPM2RAD = Math.PI / 30;

/** Par a plena carga [N m] por interpolación lineal de la curva. */
export function fullTorque(eng, rpm) {
  const r = eng.rpm, t = eng.torque;
  if (rpm <= r[0]) return t[0];
  if (rpm >= r[r.length - 1]) return t[t.length - 1];
  let i = 1;
  while (rpm > r[i]) i++;
  const f = (rpm - r[i - 1]) / (r[i] - r[i - 1]);
  return t[i - 1] + f * (t[i] - t[i - 1]);
}

/** Par del motor con acelerador [0..1]: interpolación entre freno motor y plena carga. */
export function engineTorque(eng, rpm, throttle) {
  if (eng.constantPower) {               // motor idealizado para validación (potencia constante)
    const w = Math.max(rpm, 1000) * RPM2RAD;
    return throttle * eng.constantPower / w;
  }
  if (rpm >= eng.limiter) return -eng.brakeTorque;
  const rpmc = Math.max(rpm, eng.idle * 0.5);
  const tFull = fullTorque(eng, rpmc);
  const tDrag = -eng.brakeTorque * (rpmc / eng.limiter);
  return tDrag + throttle * (tFull - tDrag);
}

export function enginePower(eng, rpm) { return fullTorque(eng, rpm) * rpm * RPM2RAD; }

/** Relación total (caja · grupo) de la marcha g (1..n). */
export function totalRatio(p, gear) { return p.gears[gear - 1] * p.finalDrive; }

/**
 * Fuerza tractora máxima en rueda a la velocidad v [m/s] eligiendo la mejor marcha.
 * @param throttle posición del acelerador (1 = plena carga; < 1 interpola con el freno motor como engineTorque)
 */
export function maxTractiveForce(p, v, throttle = 1) {
  const R = p.R[2];
  let best = 0, bestGear = 1;
  for (let g = 1; g <= p.gears.length; g++) {
    const ratio = totalRatio(p, g);
    const rpm = (v / R) * ratio / RPM2RAD;
    if (rpm > p.engine.limiter) continue;
    let T = p.engine.constantPower ? p.engine.constantPower / (Math.max(rpm, 1000) * RPM2RAD) : fullTorque(p.engine, Math.max(rpm, p.engine.idle));
    if (throttle < 1) {
      if (p.engine.constantPower) T *= throttle;
      else {
        const tDrag = -p.engine.brakeTorque * (Math.max(rpm, p.engine.idle * 0.5) / p.engine.limiter);
        T = tDrag + throttle * (T - tDrag);
      }
    }
    const F = T * ratio * p.driveEff / R;
    if (F > best) { best = F; bestGear = g; }
  }
  return { F: best, gear: bestGear };
}

/**
 * Diferencial de discos (tipo Salisbury): par de bloqueo = precarga + %·|par de entrada|,
 * con rampa distinta en tracción (power) y retención (coast).
 * Devuelve el par transferido Tc: T_izq = Tin/2 - Tc, T_der = Tin/2 + Tc.
 */
export function lsdTransfer(car, Tin, wL, wR) {
  const lockFrac = Tin >= 0 ? car.diffPower : car.diffCoast;
  const Tlock = car.diffPreload + lockFrac * Math.abs(Tin);
  let Tc = car.p.diffStiffness * (wL - wR);
  if (Tc > Tlock) Tc = Tlock; else if (Tc < -Tlock) Tc = -Tlock;
  return Tc;
}
