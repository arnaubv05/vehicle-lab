// Tests de las funciones añadidas: piloto automático por curva, trazada editada, silueta / límites de pista
// y sonido V12. Mismo formato que physics.tests.js (lista de comprobaciones medido frente a esperado).

import { buildCar, defaultSetup } from '../src/physics/setup.js';
import { Track } from '../src/track/track.js';
import { computeRacingLine } from '../src/ai/racingline.js';
import { Autopilot } from '../src/ai/autopilot.js';
import { Simulation, runFlyingLap, DT } from '../src/sim/simulation.js';
import { buildEditedLine, handleCoefficients, deltaAt } from '../src/ai/lineEdit.js';
import { footprint, checkFootprint, lineFootprint } from '../src/physics/footprint.js';
import { V12Synth } from '../src/audio/v12synth.js';

function chk(label, measured, expected, tolRel, unit = '', tolAbs = 0) {
  const err = Math.abs(measured - expected);
  const tol = Math.max(Math.abs(expected) * tolRel, tolAbs);
  return { label, measured, expected, tol, unit, pass: Number.isFinite(measured) && err <= tol };
}
function chkTrue(label, cond, detail = '') { return { label, measured: detail, expected: 'verdadero', pass: !!cond, bool: true }; }

let _ctx = null;
function ctx() {
  if (!_ctx) { const track = Track.catalunya(); _ctx = { track, line: computeRacingLine(track) }; }
  return _ctx;
}
const zoneOf = name => { const { track, line } = ctx(); return new Autopilot(line, buildCar(defaultSetup()), { track }).zones.find(z => z.name === name); };
const lap = plan => { const { track, line } = ctx(); return runFlyingLap(track, line, defaultSetup(), { plan, telemetry: true }); };
/** Primer punto (distancia sobre la línea central) con freno > 5 % en la ventana [s0, s1]. */
function brakeStart(r, s0, s1) {
  const l = r.lap; for (let i = 0; i < l.n; i++) { const s = i * l.ds; if (s >= s0 && s <= s1 && l.data.brk[i] > 5) return s; } return NaN;
}
function maxIn(r, key, s0, s1) {
  const l = r.lap; let m = -Infinity; for (let i = 0; i < l.n; i++) { const s = i * l.ds; if (s >= s0 && s <= s1) m = Math.max(m, l.data[key][i]); } return m;
}

// ---------- utilidades de audio ----------
const FS = 48000;
function renderSynth(rpm, load, sec = 0.6, warm = 0.4) {
  const s = new V12Synth(FS, 11); s.rpm = rpm; s.load = load; s.gain = 1;
  s.setTarget({ rpm, load, ramp: 0.016 });
  const n = Math.round((sec + warm) * FS), L = new Float32Array(n), R = new Float32Array(n);
  s.process(L, R, n);
  const M = new Float32Array(n - Math.round(warm * FS));
  for (let i = 0; i < M.length; i++) { const k = i + Math.round(warm * FS); M[i] = 0.5 * (L[k] + R[k]); }
  return M;
}
function goertzel(x, f) {
  const w = 2 * Math.PI * f / FS, c = 2 * Math.cos(w); let s1 = 0, s2 = 0;
  for (let i = 0; i < x.length; i++) { const hw = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (x.length - 1)); const s = x[i] * hw + c * s1 - s2; s2 = s1; s1 = s; }
  return Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - c * s1 * s2));
}
const rmsOf = x => { let r = 0; for (const v of x) r += v * v; return Math.sqrt(r / x.length); };
const dB = x => 20 * Math.log10(x + 1e-12);
const jumpRatio = x => { let m = 0, sd = 0; for (let i = 1; i < x.length; i++) { const d = x[i] - x[i - 1]; m = Math.max(m, Math.abs(d)); sd += d * d; } return m / Math.sqrt(sd / x.length); };

export const FEATURE_TESTS = [
  {
    name: 'Plan por defecto: el piloto conduce exactamente igual que antes',
    run() {
      const { track, line } = ctx();
      const car = buildCar(defaultSetup());
      const ap0 = new Autopilot(line, car, { push: 0.97 });                       // sin circuito → sin plan
      const ap1 = new Autopilot(line, car, { push: 0.97, track, corners: {} });   // con plan vacío
      let diff = 0;
      for (let i = 0; i < line.N; i++) diff = Math.max(diff, Math.abs(ap0.vRef[i] - ap1.vRef[i]));
      return [
        chkTrue('Perfil de velocidad idéntico (diferencia máxima)', diff === 0, `${diff} m/s`),
        chkTrue('Sin puntos de control la trazada es la óptima', buildEditedLine(track, line, []) === line),
        chkTrue('Sin ajustes no hay límite de acelerador', ap1.gasCap === null),
        chkTrue('13 curvas con zona de frenada y de tracción', ap1.zones.length === 13, `${ap1.zones.length}`),
      ];
    },
  },
  {
    name: 'Piloto por curva: el freno cambia el punto de frenada (vuelta a 1 kHz)',
    run() {
      const { line } = ctx();
      const z = zoneOf('T1 Elf');
      const s0 = line.sCentre[z.iBrake] - 200, s1 = line.sCentre[z.iApex];
      const base = lap(null), soft = lap({ corners: { 'T1 Elf': { gas: 100, brake: 70 } } }), hard = lap({ corners: { 'T1 Elf': { gas: 100, brake: 105 } } });
      const b0 = brakeStart(base, s0, s1), b70 = brakeStart(soft, s0, s1), b105 = brakeStart(hard, s0, s1);
      return [
        chkTrue('Las tres vueltas son válidas', base.valid && soft.valid && hard.valid, `${base.reason} / ${soft.reason} / ${hard.reason}`),
        chkTrue('Freno 70 % en T1: empieza a frenar al menos 15 m antes', b0 - b70 >= 15, `${(b0 - b70).toFixed(0)} m antes`),
        chkTrue('Freno 70 % en T1: la vuelta es más lenta', soft.time > base.time, `${base.time.toFixed(3)} → ${soft.time.toFixed(3)} s`),
        chkTrue('Freno 105 % en T1: frena más tarde', b105 > b0, `${(b105 - b0).toFixed(0)} m después`),
      ];
    },
  },
  {
    name: 'Piloto por curva: el gas limita el acelerador en la salida (vuelta a 1 kHz)',
    run() {
      const { line } = ctx();
      const z = zoneOf('T5 Seat');
      const sA = line.sCentre[z.iApex] + 4, sE = line.sCentre[z.iExitEnd];
      const base = lap(null), cap = lap({ corners: { 'T5 Seat': { gas: 60, brake: 100 } } });
      const thrBase = maxIn(base, 'thr', sA, sE), thrCap = maxIn(cap, 'thr', sA, sE);
      const thrAfter = maxIn(cap, 'thr', sE + 5, sE + 90);
      return [
        chkTrue('Vueltas válidas', base.valid && cap.valid, `${base.reason} / ${cap.reason}`),
        chk('Acelerador máximo en la salida de T5 con gas 60 %', thrCap, 60, 0, '%', 0.5),
        chkTrue('Sin ajuste, el piloto sí pisa a fondo en esa salida', thrBase > 99, `${thrBase.toFixed(1)} %`),
        chkTrue('Pasada la zona, vuelve a pisar a fondo', thrAfter > 99, `${thrAfter.toFixed(1)} %`),
        chkTrue('La vuelta es más lenta', cap.time > base.time, `${base.time.toFixed(3)} → ${cap.time.toFixed(3)} s`),
      ];
    },
  },
  {
    name: 'Trazada editada: pasa por los puntos, es suave y solo cambia dentro del radio',
    run() {
      const { track, line } = ctx();
      const L = track.length, i1 = 300, i2 = 1200;
      const H = [{ s: line.sCentre[i1], n: line.offset[i1] + 1.2, R: 40 }, { s: line.sCentre[i2], n: line.offset[i2] - 0.8, R: 25 }];
      const E = buildEditedLine(track, line, H);
      const errPass = Math.max(Math.abs(E.offset[i1] - H[0].n), Math.abs(E.offset[i2] - H[1].n));
      let outside = 0, inside = 0, geo = 0;
      for (let i = 0; i < line.N; i++) {
        const s = line.sCentre[i];
        const near = H.some(h => { const d = Math.abs(s - h.s) % L; return Math.min(d, L - d) < h.R; });
        const d = Math.abs(E.offset[i] - line.offset[i]);
        if (near) inside = Math.max(inside, d); else outside = Math.max(outside, d);
        const ti = Math.round(s / track.ds) % track.N;
        geo = Math.max(geo, Math.abs(Math.hypot(E.x[i] - track.x[ti], E.y[i] - track.y[ti]) - Math.abs(E.offset[i])));
      }
      // continuidad de la curvatura añadida (≈ Δn''): si es continua, el salto máximo entre muestras
      // consecutivas se reduce a la mitad al muestrear con la mitad de paso; en una esquina no se reduciría
      const coef = handleCoefficients(H, line, L);
      const jump = hs => {
        const d2 = s => (deltaAt(s + hs, H, coef, L) - 2 * deltaAt(s, H, coef, L) + deltaAt(s - hs, H, coef, L)) / (hs * hs);
        let m = 0, prev = d2(H[0].s - 50);
        for (let s = H[0].s - 50 + hs; s <= H[0].s + 50; s += hs) { const v = d2(s); m = Math.max(m, Math.abs(v - prev)); prev = v; }
        return m;
      };
      const ratio = jump(1) / jump(0.5);
      return [
        chk('Error al pasar por los puntos de control', errPass, 0, 0, 'm', 0.001),
        chk('Cambio máximo fuera del radio de influencia', outside, 0, 0, 'm', 1e-9),
        chkTrue('Dentro del radio sí cambia', inside > 0.79, `${inside.toFixed(3)} m`),
        chk('Curvatura continua (sin esquinas): salto con paso 1 m / con paso 0,5 m', ratio, 2, 0.15),
        chk('La posición lateral dibujada coincide con la distancia al eje', geo, 0, 0, 'm', 1e-9),
      ];
    },
  },
  {
    name: 'Silueta del editor: misma regla de límites de pista que la simulación',
    run() {
      const { track, line } = ctx();
      const fp = footprint(buildCar(defaultSetup()).p);
      // plan que lleva la trazada fuera de la pista en la recta de meta (s ≈ 300 m, 8,4 m a la izquierda)
      const plan = { handles: [{ s: 300, n: track.halfWidth + 2.4, R: 60 }] };
      const sim = new Simulation({ track, line, setup: defaultSetup(), telemetry: false, plan });
      let samples = 0, mismatch = 0, offSamples = 0;
      const o = {};
      for (let k = 0; k < 25000 && !sim.spun; k++) {
        sim.step(DT);
        if (k % 20) continue;
        const v = sim.veh;
        // los flags de la física se calculan con la posición al inicio del paso (prev*)
        checkFootprint(track, fp, v.prevX, v.prevY, v.prevPsi, sim.hint, o);
        samples++;
        for (let i = 0; i < 4; i++) if (o.wheels[i].onTrack !== v.onTrack[i]) mismatch++;
        if (o.anyOff) offSamples++;
      }
      const lfEdit = lineFootprint(track, sim.line, fp), lfBase = lineFootprint(track, line, fp);
      const edited = runFlyingLap(track, line, defaultSetup(), { plan });
      return [
        chkTrue('Rueda a rueda, el editor y la física dicen lo mismo', mismatch === 0, `${mismatch} discrepancias en ${samples * 4} ruedas (${offSamples} muestras con ruedas fuera)`),
        chkTrue('La prueba incluye muestras con ruedas fuera de pista', offSamples > 20, `${offSamples}`),
        chkTrue('Trazada óptima: sin tramos con las 4 ruedas fuera', lfBase.invalidRuns === 0, `${lfBase.invalidRuns}`),
        chkTrue('Trazada sacada de pista: el editor marca el tramo inválido', lfEdit.invalidRuns >= 1, `${lfEdit.invalidRuns} tramo(s)`),
        chkTrue('… y la vuelta simulada con esa trazada no es válida', !edited.valid, edited.reason),
      ];
    },
  },
  {
    name: 'Sonido V12: orden de encendido, tono, carga y continuidad',
    run() {
      const out = [];
      // orden 6 (6 explosiones por vuelta) por encima del orden 3 de cada bancada
      for (const rpm of [3000, 6000, 9000]) {
        const x = renderSynth(rpm, 1), f1 = rpm / 60;
        const a3 = goertzel(x, 3 * f1), a6 = goertzel(x, 6 * f1);
        out.push(chkTrue(`${rpm} rpm: el orden 6 (${(6 * f1).toFixed(0)} Hz) domina sobre el orden 3 en ≥ 10 dB`, dB(a6) - dB(a3) >= 10, `${(dB(a6) - dB(a3)).toFixed(1)} dB`));
      }
      // el tono sigue al régimen: el pico del orden 6 se desplaza en la misma proporción que las rpm
      const peakNear = (x, f) => { let best = 0, fb = f; for (let g = f * 0.85; g <= f * 1.15; g += 1) { const a = goertzel(x, g); if (a > best) { best = a; fb = g; } } return fb; };
      const p6 = peakNear(renderSynth(6000, 1), 600), p9 = peakNear(renderSynth(9000, 1), 900);
      out.push(chk('Pico del orden 6 a 9000 / 6000 rpm (= 1,5)', p9 / p6, 1.5, 0.01));
      // la carga: más acelerador, más presión en cada explosión → más nivel
      const dl = dB(rmsOf(renderSynth(9000, 1))) - dB(rmsOf(renderSynth(9000, 0)));
      out.push(chkTrue('Plena carga suena al menos 10 dB más que en retención (9000 rpm)', dl >= 10, `${dl.toFixed(1)} dB`));
      // continuidad: barrido 4000 → 10000 rpm como llega de la app (rampas de 16 ms)
      const s = new V12Synth(FS, 5); s.rpm = 4000; s.load = 1; s.gain = 1;
      const sweep = [];
      for (let f = 0; f < 125; f++) {
        s.setTarget({ rpm: 4000 + 6000 * f / 124, load: 1, ramp: 0.016 });
        const n = Math.round(0.016 * FS), L = new Float32Array(n), R = new Float32Array(n);
        s.process(L, R, n);
        for (let i = 0; i < n; i++) sweep.push(0.5 * (L[i] + R[i]));
      }
      const steady = jumpRatio(renderSynth(9000, 1, 1.0)), swept = jumpRatio(sweep.slice(Math.round(0.3 * FS)));
      const finite = sweep.every(Number.isFinite), peak = Math.max(...sweep.map(Math.abs));
      out.push(chkTrue('Barrido de régimen sin saltos: salto máximo ≤ 1,6× el de régimen fijo', swept <= 1.6 * steady, `${swept.toFixed(1)} vs ${steady.toFixed(1)}`));
      out.push(chkTrue('Sin valores no numéricos ni saturación digital', finite && peak < 1, `pico ${peak.toFixed(2)}`));
      // corte de encendido (cambio de marcha): baja el nivel mientras dura
      const c = new V12Synth(FS, 9); c.rpm = 9000; c.load = 1; c.gain = 1;
      const seg = (rpm, cut, ms) => { c.setTarget({ rpm, load: cut ? 0 : 1, cut, ramp: ms / 1000 }); const n = Math.round(ms / 1000 * FS), L = new Float32Array(n), R = new Float32Array(n); c.process(L, R, n); return L; };
      seg(9000, false, 400); const pre = rmsOf(seg(9000, false, 50)); const during = rmsOf(seg(7200, true, 50).slice(Math.round(0.015 * FS)));
      out.push(chkTrue('El corte de encendido del cambio baja el nivel ≥ 6 dB', dB(pre) - dB(during) >= 6, `${(dB(pre) - dB(during)).toFixed(1)} dB`));
      return out;
    },
  },
];
