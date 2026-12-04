// Web Worker del optimizador: evalúa setups con una vuelta lanzada del piloto automático.
import { Track } from '../track/track.js';
import { computeRacingLine } from '../ai/racingline.js';
import { runFlyingLap } from '../sim/simulation.js';

// Usa el mismo plan de conducción (trazada editada + ajustes por curva) que la simulación principal:
// si no, buscaría el mejor setup para otra trazada y otro piloto.
let track = null, line = null, plan = null;

self.onmessage = (ev) => {
  const msg = ev.data;
  if (msg.type === 'init') {
    track = Track.catalunya();
    line = computeRacingLine(track);
    plan = msg.plan || null;
    self.postMessage({ type: 'ready' });
  } else if (msg.type === 'eval') {
    const t0 = performance.now();
    let res;
    try { res = runFlyingLap(track, line, msg.setup, { push: msg.push ?? 0.97, plan }); delete res.lap; }
    catch (e) { res = { time: NaN, valid: false, reason: String(e), progress: 0 }; }
    self.postMessage({ type: 'result', id: msg.id, idx: msg.idx, setup: msg.setup, res, ms: performance.now() - t0 });
  }
};
