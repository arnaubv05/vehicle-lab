// Registro de telemetría por distancia (estilo adquisición de datos de competición: canal vs distancia).

const DEG = 180 / Math.PI;

export const CHANNELS = [
  { key: 't',     label: 'Tiempo',            unit: 's',   get: (v, s) => s.lapTime },
  { key: 'speed', label: 'Velocidad',         unit: 'km/h', get: v => v.speed * 3.6 },
  { key: 'thr',   label: 'Acelerador',        unit: '%',   get: v => v.throttle * 100 },
  { key: 'brk',   label: 'Freno',             unit: '%',   get: v => v.brake * 100 },
  { key: 'steer', label: 'Ángulo de rueda',   unit: '°',   get: v => v.steer * DEG },
  { key: 'gear',  label: 'Marcha',            unit: '',    get: v => v.gear },
  { key: 'rpm',   label: 'Régimen',           unit: 'rpm', get: v => v.rpm },
  { key: 'ax',    label: 'Acel. longitudinal', unit: 'g',  get: v => v.ax / 9.81 },
  { key: 'ay',    label: 'Acel. lateral',     unit: 'g',   get: v => v.ay / 9.81 },
  { key: 'aF',    label: 'Deriva delantera',  unit: '°',   get: v => -0.5 * (v.alpha[0] + v.alpha[1]) * DEG },
  { key: 'aR',    label: 'Deriva trasera',    unit: '°',   get: v => -0.5 * (v.alpha[2] + v.alpha[3]) * DEG },
  { key: 'beta',  label: 'Deriva del vehículo β', unit: '°', get: v => v.beta * DEG },
  { key: 'FzFL',  label: 'Carga FL',          unit: 'N',   get: v => v.Fz[0] },
  { key: 'FzFR',  label: 'Carga FR',          unit: 'N',   get: v => v.Fz[1] },
  { key: 'FzRL',  label: 'Carga RL',          unit: 'N',   get: v => v.Fz[2] },
  { key: 'FzRR',  label: 'Carga RR',          unit: 'N',   get: v => v.Fz[3] },
  { key: 'downF', label: 'Downforce delantero', unit: 'N', get: v => v.downF },
  { key: 'downR', label: 'Downforce trasero', unit: 'N',   get: v => v.downR },
  { key: 'drag',  label: 'Resistencia aero',  unit: 'N',   get: v => v.drag },
  { key: 'bal',   label: 'Balance aero',      unit: '% del.', get: v => v.aeroBalance * 100 },
  { key: 'rhF',   label: 'Altura delantera',  unit: 'mm',  get: v => v.rhF * 1000 },
  { key: 'rhR',   label: 'Altura trasera',    unit: 'mm',  get: v => v.rhR * 1000 },
  { key: 'kF',    label: 'Deslizamiento long. del.', unit: '%', get: v => 50 * (v.kappa[0] + v.kappa[1]) },
  { key: 'kR',    label: 'Deslizamiento long. tras.', unit: '%', get: v => 50 * (v.kappa[2] + v.kappa[3]) },
  { key: 'x',     label: 'X', unit: 'm', get: v => v.x },
  { key: 'y',     label: 'Y', unit: 'm', get: v => v.y },
];
export const CH_INDEX = Object.fromEntries(CHANNELS.map((c, i) => [c.key, i]));

export class LapRecorder {
  constructor(trackLength, ds = 2) {
    this.ds = ds;
    this.nMax = Math.ceil(trackLength / ds) + 4;
    this.data = {};
    for (const c of CHANNELS) this.data[c.key] = new Float32Array(this.nMax);
    this.n = 0;
  }
  reset() { this.n = 0; }
  /** Registra muestras hasta la distancia de vuelta d. */
  record(d, veh, simState) {
    while (this.n < this.nMax && this.n * this.ds <= d) {
      for (const c of CHANNELS) this.data[c.key][this.n] = c.get(veh, simState);
      this.n++;
    }
  }
  /** Copia compacta para almacenar la vuelta. */
  freeze() {
    const out = {};
    for (const c of CHANNELS) out[c.key] = this.data[c.key].slice(0, this.n);
    return out;
  }
}

/** Valor de un canal a la distancia d (interpolación lineal). */
export function channelAt(lap, key, d) {
  const arr = lap.data[key];
  if (!arr || lap.n < 2) return NaN;
  const f = d / lap.ds;
  const i = Math.floor(f);
  if (i < 0) return arr[0];
  if (i >= lap.n - 1) return arr[lap.n - 1];
  return arr[i] + (f - i) * (arr[i + 1] - arr[i]);
}

/** Delta de tiempo de B respecto a A en función de la distancia (B − A, positivo = B más lento). */
export function deltaTime(lapA, lapB) {
  const n = Math.min(lapA.n, lapB.n);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = lapB.data.t[i] - lapA.data.t[i];
  return out;
}
