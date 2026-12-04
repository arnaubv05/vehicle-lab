// Punto de entrada: construye circuito, trazada, simulación, render e interfaz, y ejecuta el bucle
// principal (física a paso fijo de 1 ms con acumulador, render a la frecuencia de la pantalla con interpolación).

import { Track } from './track/track.js';
import { computeRacingLine } from './ai/racingline.js';
import { Simulation, DT, runFlyingLap } from './sim/simulation.js';
import { defaultSetup, clampSetup, SETUP_DEFS } from './physics/setup.js';
import { defaultPlan, normalizePlan, cornerSetting } from './ai/driverPlan.js';
import { HumanInput } from './ui/input.js';
import { HUD } from './ui/hud.js';
import { TelemetryView } from './ui/telemetryView.js';
import { SetupPanel } from './ui/setupPanel.js';
import { WhyPanel } from './ui/whyPanel.js';
import { OptimizerPanel } from './ui/optimizerPanel.js';
import { LapsPanel } from './ui/lapsPanel.js';
import { PilotPanel, zoneColors, cornerState } from './ui/pilotPanel.js';
import { LineEditor } from './ui/lineEditor.js';
import { FreeCam } from './ui/freeCam.js';
import { EngineSound } from './audio/engineSound.js';
import { $, el, fmtLap } from './ui/dom.js';
import { channelAt } from './sim/telemetry.js';
import { baseOffsetAt } from './ai/lineEdit.js';
import { LabsPanel, labFromHash } from '../../shared/labs.js';
import { VD_LABS } from './labs/labs.js';
import { AeroKitPanel, builtinWing } from './ui/aeroKitPanel.js';
import { loadKit, saveWing, withKit } from '../../shared/aerokit.js';

const state = { paused: false, timeScale: 1, lapA: 'live', lapB: null, spunAt: null, showLine: true, lineColor: 'speed' };
const PLAN_KEY = 'vdsim.plan.v1';

function loadPlan() {
  try { const t = localStorage.getItem(PLAN_KEY); return t ? normalizePlan(JSON.parse(t)) : defaultPlan(); } catch { return defaultPlan(); }
}
function savePlan(plan) {
  try { localStorage.setItem(PLAN_KEY, JSON.stringify(normalizePlan(plan))); } catch { /* almacenamiento no disponible: el plan dura lo que la sesión */ }
}

async function boot() {
  const loading = $('#loading');
  const setStatus = t => { $('#loadingText').textContent = t; };
  setStatus('Construyendo el circuito (spline)…');
  await frame();
  const track = Track.catalunya();
  setStatus('Calculando la trazada ideal (mínima curvatura)…');
  await frame();
  const baseLine = computeRacingLine(track);
  setStatus('Preparando el modelo de vehículo y el perfil de velocidad…');
  await frame();
  const sim = new Simulation({ track, line: baseLine, setup: defaultSetup(), plan: loadPlan() });
  const input = new HumanInput();
  const sound = new EngineSound();

  // render 3D (si WebGL no está disponible la simulación y la telemetría siguen funcionando)
  let renderer = null, CAMERA_LABELS = {}, freeCam = null;
  try {
    setStatus('Cargando Three.js y la escena 3D…');
    const mod = await import('./render/scene.js');
    CAMERA_LABELS = mod.CAMERA_LABELS;
    renderer = new mod.Renderer($('#view3d'), track, sim.line);
    freeCam = new FreeCam($('#view3d'), renderer);
  } catch (e) {
    console.error(e);
    $('#viewWrap').append(el('div', { class: 'webgl-error' }, 'No se pudo iniciar la vista 3D (WebGL o Three.js no disponibles). La simulación, la telemetría y el optimizador siguen funcionando. Detalle: ' + (e.message || e)));
  }

  const hud = new HUD($('#hud'), track, sim.line);
  const why = new WhyPanel($('#tab-why'), { line: sim.line, track });
  why.setPlan(sim.line, sim.plan.corners);
  const lapsPanel = new LapsPanel($('#tab-laps'), {
    onSelect: (which, lap) => { state['lap' + which] = lap; refreshLaps(); },
    onDelete: lap => {
      sim.laps = sim.laps.filter(l => l !== lap);
      if (state.lapA === lap) state.lapA = 'live';
      if (state.lapB === lap) state.lapB = sim.bestLap();
      refreshLaps();
    },
  });
  const tele = new TelemetryView($('#telemetry'), {
    trackLength: track.length,
    onCursor: d => { state.cursor = d; },
    onSelect: (which, val) => {
      state['lap' + which] = val === 'live' ? 'live' : val === 'none' ? null : sim.laps.find(l => String(l.id) === val);
      refreshLaps();
    },
  });

  // --- trazada: colores (velocidad o zonas del piloto) y etiquetas de curva ---
  const recolorLine = () => {
    if (!renderer) return;
    const ap = sim.autopilot;
    if (state.lineColor === 'zones') renderer.setLineColors(zoneColors(sim.line, ap.profile, ap.planned.arrays));
    else renderer.setLineSpeeds(ap.vRef);
    const zones = ap.zones || [];
    renderer.setCornerLabels(zones.map(z => {
      const out = -Math.sign(z.kappa) * 16;
      return { x: sim.line.x[z.iApex] + out * sim.line.nx[z.iApex], y: sim.line.y[z.iApex] + out * sim.line.ny[z.iApex], text: z.name.split(' ')[0], color: cornerState(cornerSetting(sim.plan, z.name)).color };
    }));
  };

  // --- plan de conducción (trazada editada + ajustes por curva) ---
  let pilot = null, editor = null;
  const applyPlan = next => {
    const res = sim.setPlan(next);
    if (res.lineChanged) {
      if (renderer) renderer.setLine(sim.line);
      hud.line = sim.line;
    }
    if (res.lineChanged || res.cornersChanged) {
      why.setPlan(sim.line, sim.plan.corners);
      updateSummary();
      recolorLine();
      if (pilot) pilot.refresh();
      savePlan(sim.plan);
    }
    return res;
  };

  let refreshKit = () => {};             // alerones de AeroLab (se define tras crear el panel de setup)
  const setupPanel = new SetupPanel($('#tab-setup'), sim.setup, {
    onChange: (next, prev, reason) => {
      sim.setSetup(next);
      recolorLine();
      const res = why.explain(prev, next, reason);
      updateSummary();
      if (pilot) pilot.refresh();
      if (editor) editor.refresh();
      refreshKit();
      if (res && res.changes.length) flashTab('why');
    },
  });
  // «Del túnel a la pista»: alerones diseñados en AeroLab, debajo del grupo de aerodinámica
  const kitBox = el('fieldset', { class: 'group kit' });
  setupPanel.groupBoxes['Aerodinámica'].after(kitBox);
  const kitPanel = new AeroKitPanel(kitBox, { getSetup: () => sim.setup, apply: (s, reason) => setupPanel.set(s, reason) });
  refreshKit = () => {
    const k = sim.setup.aeroKit || {}, why = 'Sustituido por el alerón importado de AeroLab: este ángulo no tiene efecto';
    setupPanel.setLocks({ ...(k.front ? { frontWing: why } : {}), ...(k.rear ? { rearWing: why } : {}) });
    kitPanel.refresh();
  };
  refreshKit();
  const updateSummary = () => {
    const a = why.analysis(sim.setup), r = a.rep;
    setupPanel.setSummary(
      `<div><span>Tiempo est.</span><b class="mono">${fmtLap(a.lapTime)}</b></div>` +
      `<div><span>Balance aero 250</span><b class="mono">${(r.aero250.balance * 100).toFixed(1)} %</b></div>` +
      `<div><span>ClA / CdA</span><b class="mono">${r.aero250.clA.toFixed(2)} / ${r.aero250.cdA.toFixed(2)}</b></div>` +
      `<div><span>LLTD del.</span><b class="mono">${(r.lltd * 100).toFixed(1)} %</b></div>` +
      `<div><span>Reparto ideal 250/100</span><b class="mono">${r.brk250.idealBias.toFixed(1)}/${r.brk100.idealBias.toFixed(1)} %</b></div>` +
      `<div><span>V. punta</span><b class="mono">${r.vTop.toFixed(1)} km/h</b></div>`);
  };
  updateSummary();

  const optimizer = new OptimizerPanel($('#tab-opt'), {
    getSetup: () => sim.setup,
    getPlan: () => sim.plan,
    onApply: s => { setupPanel.set(s, 'optimizador'); flashTab('why'); },
  });

  const focusCorner = z => {
    if (!freeCam) return;
    freeCam.focus(sim.line.x[z.iApex], sim.line.y[z.iApex], 190);
    setCamLabel();
  };
  pilot = new PilotPanel($('#tab-pilot'), {
    track,
    getAutopilot: () => sim.autopilot,
    getCorners: () => sim.plan.corners,
    onChange: corners => applyPlan({ ...sim.plan, corners }),
    onFocus: focusCorner,
    onColorMode: on => { state.lineColor = on ? 'zones' : 'speed'; recolorLine(); },
  });

  editor = new LineEditor({
    root: $('#tab-line'), viewWrap: $('#viewWrap'),
    track, baseLine, renderer, freeCam, carParams: sim.car.p,
    getLine: () => sim.line,
    getHandles: () => sim.plan.handles,
    getAutopilot: () => sim.autopilot,
    getPlan: () => sim.plan,
    onChange: handles => applyPlan({ ...sim.plan, handles }),
    onImport: plan => applyPlan(normalizePlan(plan)),
    onEnter: () => {
      state.pausedBeforeEdit = state.paused;
      if (!state.paused) togglePause();
      if (renderer) renderer.lineMesh.visible = true;
      showTab('line');
      $('#editBtn').classList.add('active');
      setCamLabel();
    },
    onExit: () => {
      if (state.paused !== state.pausedBeforeEdit) togglePause();
      if (state.labReturn) { state.labReturn = false; showTab('labs'); }   // el editor se abrió desde una práctica
      if (renderer) renderer.lineMesh.visible = state.showLine;
      $('#editBtn').classList.remove('active');
      setCamLabel();
    },
    onTest: () => {
      editor.exit();
      setMode('auto');
      sim.resetFlying();
      if (state.paused) togglePause();
    },
  });

  // --- pestañas ---
  const tabs = document.querySelectorAll('.tabs button');
  const showTab = id => {
    tabs.forEach(b => b.classList.toggle('active', b.dataset.tab === id));
    document.querySelectorAll('.tab').forEach(t => t.classList.toggle('active', t.id === 'tab-' + id));
    if (id === 'opt') optimizer.draw();
    if (id === 'pilot') pilot.refresh();
  };
  tabs.forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
  const flashTab = id => { const b = document.querySelector(`.tabs button[data-tab="${id}"]`); b.classList.remove('flash'); void b.offsetWidth; b.classList.add('flash'); };

  // --- barra superior ---
  const modeBtns = document.querySelectorAll('[data-mode]');
  const setMode = m => {
    sim.mode = m;
    modeBtns.forEach(b => b.classList.toggle('active', b.dataset.mode === m));
    if (m === 'manual') { input.steer = 0; }
  };
  modeBtns.forEach(b => b.addEventListener('click', () => setMode(b.dataset.mode)));
  const camBtn = $('#camBtn');
  const setCamLabel = () => { camBtn.textContent = 'Cámara: ' + (renderer ? CAMERA_LABELS[renderer.camMode] : '—'); };
  camBtn.addEventListener('click', () => { if (editor.active) return; if (renderer) renderer.cycleCamera(); setCamLabel(); });
  setCamLabel();
  $('#speedSel').addEventListener('change', e => { state.timeScale = +e.target.value; });
  const pauseBtn = $('#pauseBtn');
  const togglePause = () => { state.paused = !state.paused; pauseBtn.textContent = state.paused ? 'Reanudar' : 'Pausa'; pauseBtn.classList.toggle('active', state.paused); };
  pauseBtn.addEventListener('click', togglePause);
  $('#resetBtn').addEventListener('click', () => sim.resetFlying());
  $('#standBtn').addEventListener('click', () => sim.resetStanding());
  $('#lineBtn').addEventListener('click', e => { state.showLine = !state.showLine; if (renderer && !editor.active) renderer.lineMesh.visible = state.showLine; e.currentTarget.classList.toggle('active', state.showLine); });
  $('#editBtn').addEventListener('click', () => (editor.active ? editor.exit() : editor.enter()));
  $('#autoShift').addEventListener('change', e => { input.autoShift = e.target.checked; });
  $('#helpBtn').addEventListener('click', () => $('#help').showModal());
  $('#helpClose').addEventListener('click', () => $('#help').close());

  // sonido (los navegadores exigen un clic del usuario antes de reproducir audio)
  const soundBtn = $('#soundBtn'), volume = $('#volume');
  const setSoundUI = () => { soundBtn.textContent = sound.on ? 'Sonido: sí' : 'Sonido: no'; soundBtn.classList.toggle('active', sound.on); volume.disabled = !sound.on; };
  soundBtn.addEventListener('click', async () => {
    try { if (sound.on) sound.stop(); else await sound.start(+volume.value / 100); }
    catch (e) { console.error(e); hud.message('No se pudo iniciar el sonido: ' + (e.message || e), 'warn'); setTimeout(() => hud.message(''), 3000); }
    setSoundUI();
  });
  volume.addEventListener('input', () => sound.setVolume(+volume.value / 100));
  setSoundUI();

  window.addEventListener('keydown', e => {
    if (editor.handleKey(e)) return;
    if (e.target && /input|select|textarea/i.test(e.target.tagName)) return;
    const k = e.key.toLowerCase();
    if (k === 'c') { if (renderer) renderer.cycleCamera(); setCamLabel(); }
    else if (k === 'p') togglePause();
    else if (k === 'r') sim.resetFlying();
    else if (k === 'm') setMode(sim.mode === 'auto' ? 'manual' : 'auto');
    else if (k === 'l') $('#lineBtn').click();
    else if (k === 't') editor.enter();
    else if (k === 'h' || k === 'f1') { e.preventDefault(); $('#help').showModal(); }
  });

  // --- vueltas ---
  const liveLap = () => ({ id: 'live', data: sim.recorder.data, n: sim.recorder.n, ds: sim.recorder.ds, sectors: [] });
  const resolve = x => (x === 'live' ? (sim.lapActive ? liveLap() : null) : x);
  function refreshLaps() {
    lapsPanel.update(sim.laps, state.lapA === 'live' ? null : state.lapA, state.lapB === 'live' ? null : state.lapB);
    tele.setLaps(sim.laps, state.lapA, state.lapB);
    tele.drawCharts(resolve(state.lapA), resolve(state.lapB));
  }
  sim.on('lap', lap => {
    // la validación del setup solo compara vueltas con el mismo plan de conducción (si no, mezclaría causas)
    const prevSameMode = [...sim.laps].reverse().find(l => l !== lap && l.valid && l.mode === lap.mode && l.plan === lap.plan);
    if (prevSameMode && JSON.stringify(prevSameMode.setup) !== JSON.stringify(lap.setup)) why.validate(prevSameMode, lap, track);
    if (!state.lapB || state.lapB === 'live' || (sim.bestLap() === lap)) state.lapB = sim.bestLap() || lap;
    refreshLaps();
  });
  refreshLaps();
  recolorLine();
  pilot.refresh();

  // --- prácticas guiadas: adaptador con la simulación real (shared/labs.js + src/labs/labs.js) ---
  const labApi = {
    get p() { return sim.car.p; }, corners: track.corners, defs: SETUP_DEFS,
    setup: () => sim.setup, defaults: defaultSetup,
    setSetup: part => setupPanel.set(clampSetup({ ...sim.setup, ...part }), 'práctica'),
    resetSetup: () => setupPanel.set(defaultSetup(), 'práctica'),
    analysis: s => why.analysis(s || sim.setup),
    laps: () => sim.laps,
    live: () => ({ active: sim.lapActive, dist: sim.lapDist, L: track.length, dirty: sim.lapDirty, mode: sim.mode }),
    // vuelta completa sin interfaz con la misma física, setup y plan (≈ 0,3–0,5 s); se añade a la lista de vueltas
    quickLap: () => {
      const r = runFlyingLap(track, baseLine, sim.setup, { plan: sim.plan, telemetry: true });
      if (!r.lap) return { ok: false, reason: r.reason };
      const lap = { ...r.lap, id: ++sim.lapId, mode: 'auto', quick: true };
      sim.laps.push(lap);
      sim.emit('lap', lap);
      return { ok: true, lap };
    },
    plan: () => sim.plan, planKey: () => sim.planKey, applyPlan,
    baseOffsetAt: s => baseOffsetAt(baseLine, s, track.length),
    clearLine: () => applyPlan({ ...sim.plan, handles: [] }),
    auto: () => setMode('auto'),
    resetFlying: () => { sim.resetFlying(); if (state.paused) togglePause(); },
    setTimeScale: x => { state.timeScale = x; $('#speedSel').value = String(x); },
    editLine: () => { state.labReturn = true; editor.enter(); },
    // del túnel a la pista
    kitStore: () => loadKit(),
    sendWing: w => { saveWing(w); kitPanel.refresh(); },
    mountWing: role => { const w = loadKit()[role]; if (w) setupPanel.set(withKit(sim.setup, role, w), 'aerolab'); },
    unmountWing: role => setupPanel.set(withKit(sim.setup, role, null), 'aerolab'),
    builtin: role => builtinWing(role, sim.setup),
    openAeroLab: () => { location.href = '../aerolab/index.html#ala3d'; },
  };
  const labs = new LabsPanel($('#tab-labs'), { labs: VD_LABS, api: labApi, module: 'vdsim' });
  setInterval(() => labs.tick(), 500);
  const openLabFromHash = () => { const id = labFromHash(VD_LABS); if (id) { showTab('labs'); labs.open(id); } };
  window.addEventListener('hashchange', openLabFromHash);
  openLabFromHash();

  window.addEventListener('resize', () => { if (renderer) renderer.resize(); tele.chart.draw(); pilot.drawMap(); });
  new ResizeObserver(() => { if (renderer) renderer.resize(); }).observe($('#view3d'));

  loading.classList.add('hidden');

  // --- bucle principal ---
  let last = performance.now(), acc = 0, liveT = 0, chartT = 0, fps = 60, frames = 0, fpsT = 0;
  const perf = { sim: 0, render: 0, hud: 0, live: 0, charts: 0, max: 0 };
  const ema = (k, t0) => { const d = performance.now() - t0; perf[k] = perf[k] * 0.9 + d * 0.1; return performance.now(); };
  function loop(now) {
    const dtReal = Math.min(0.1, (now - last) / 1000);
    last = now;
    let tp = performance.now();
    const tFrame = tp;
    if (!state.paused) {
      if (sim.mode === 'manual') sim.humanInput = input.sample(dtReal, sim.veh.speed, sim.car.p.maxSteer);
      acc += dtReal * state.timeScale;
      let n = Math.floor(acc / DT);
      const maxSteps = Math.round(250 * state.timeScale);
      if (n > maxSteps) { n = maxSteps; acc = 0; }
      for (let i = 0; i < n; i++) {
        sim.step(DT);
        if (sim.mode === 'manual' && sim.humanInput.shiftUp) sim.humanInput.shiftUp = false;
        if (sim.mode === 'manual' && sim.humanInput.shiftDown) sim.humanInput.shiftDown = false;
      }
      acc -= n * DT;
      // trompo o fuera de control: recolocar
      if (sim.spun) {
        if (state.spunAt == null) { state.spunAt = now; hud.message('TROMPO — recolocando en pista', 'warn'); }
        else if (now - state.spunAt > (sim.mode === 'auto' ? 900 : 1600)) { sim.recover(); state.spunAt = null; hud.message(''); }
      } else if (sim.offTrack) hud.message('FUERA DE PISTA', 'warn');
      else if (state.spunAt == null) hud.message('');
    }
    tp = ema('sim', tp);
    const alpha = state.paused ? 1 : Math.min(1, acc / DT);
    if (renderer) renderer.update(sim.veh, alpha, dtReal);
    tp = ema('render', tp);
    if (sound.on) {
      const v = sim.veh;
      sound.update({
        rpm: v.rpm, throttle: v.throttle, shifting: v.shiftT > 0, speed: v.speed, limiter: sim.car.p.engine.limiter,
        paused: state.paused, timeScale: state.timeScale, distance: renderer ? renderer.cameraDistance() : 8,
      });
    }
    // HUD y widgets
    frames++; fpsT += dtReal;
    if (fpsT > 0.5) {
      fps = frames / fpsT; frames = 0; fpsT = 0;
      // calidad adaptativa: baja sombras/resolución si el equipo no llega, y la recupera si sobra margen
      if (renderer && !state.fixedQuality) {
        state.lowT = fps < 28 ? (state.lowT || 0) + 0.5 : 0;
        state.highT = fps > 56 ? (state.highT || 0) + 0.5 : 0;
        if (state.lowT >= 2 && renderer.quality > 0) { renderer.setQuality(renderer.quality - 1); state.lowT = 0; }
        if (state.highT >= 8 && renderer.quality < 2) { renderer.setQuality(renderer.quality + 1); state.highT = 0; }
      }
    }
    const best = sim.bestLap();
    hud.update(sim, best, sim.mode, renderer ? CAMERA_LABELS[renderer.camMode] : '—', fps, renderer ? renderer.quality : 0);
    tp = ema('hud', tp);
    liveT += dtReal; chartT += dtReal;
    if (liveT > 0.05) {
      liveT = 0;
      const B = resolve(state.lapB);
      let ghost = null;
      if (best && best.data && sim.lapActive) {
        // posición del "fantasma" de la mejor vuelta al mismo tiempo de vuelta
        const t = best.data.t; let lo = 0, hi = best.n - 1;
        while (hi - lo > 1) { const m = (lo + hi) >> 1; if (t[m] < sim.lapTime) lo = m; else hi = m; }
        ghost = { x: best.data.x[lo], y: best.data.y[lo] };
      }
      if (state.cursor != null && resolve(state.lapA)) {
        const A = resolve(state.lapA);
        ghost = { x: channelAt(A, 'x', state.cursor), y: channelAt(A, 'y', state.cursor) };
      }
      hud.drawMini(sim.veh, ghost);
      tele.drawLive(sim.veh, sim.car, resolve(state.lapA), B);
      tp = ema('live', tp);
    }
    if (chartT > 0.35 && (state.lapA === 'live' || state.lapB === 'live')) { chartT = 0; tele.drawCharts(resolve(state.lapA), resolve(state.lapB)); tp = ema('charts', tp); }
    perf.max = Math.max(perf.max * 0.995, performance.now() - tFrame);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  // interfaz de depuración para pruebas automatizadas (Playwright)
  window.app = { sim, renderer, track, baseLine, get line() { return sim.line; }, setupPanel, why, optimizer, tele, state, showTab, setMode, refreshLaps, perf, pilot, editor, freeCam, sound, applyPlan, labs, labApi, kitPanel };
}

// cede un fotograma para que se pinte el texto de carga; si la pestaña está oculta (sin fotogramas),
// sigue a los 120 ms para que la carga no se quede parada
function frame() {
  return new Promise(r => {
    let done = false;
    const go = () => { if (!done) { done = true; setTimeout(r, 0); } };
    requestAnimationFrame(go);
    setTimeout(go, 120);
  });
}

boot().catch(e => {
  console.error(e);
  const t = document.getElementById('loadingText');
  if (t) t.textContent = 'Error al iniciar: ' + (e.message || e);
});
