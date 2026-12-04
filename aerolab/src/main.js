// AeroLab: arranque, bucle principal y orquestación de solver, vista, gráficas y paneles.
import { checkWebGL2, LBMGPU } from './lbm/gpu.js';
import { latticeParams, fmtRe } from './lbm/units.js';
import { CELL } from './lbm/d2q9.js';
import { buildCase, CASES, DEFAULTS, drawnExtent } from './geometry/shapes.js';
import { fillDisc } from './geometry/raster.js';
import { alpha0 } from './geometry/naca.js';
import { Monitor, surfaceAnalysis } from './analysis/stats.js';
import { Sweep, SWEEPABLE, linspace } from './analysis/sweep.js';
import { View, streamlines } from './render/view.js';
import { LineChart, css } from './ui/charts.js';
import { explain, summarize, PARAM_LABELS } from './ui/explain.js';
import { ParamPanel, CASE_SPECS, FLOW_SPECS, FIELDS, RES, control } from './ui/panels.js';
import { ComparePanel } from './ui/compare.js';
import { VLMPanel } from './ui/vlmPanel.js';
import { $, $$, el, fmt } from './ui/dom.js';
import { infoIcon } from './ui/tooltip.js';
import { PlainAnalysis } from './ui/plainAnalysis.js';
import { parseMesh } from './geometry/meshio.js';
import { Model3D, ahmedBody, AXES } from './geometry/model3d.js';
import { setActiveModel } from './geometry/modelCase.js';
import { Sim3D, GRID3 } from './sim3d.js';
import { LabsPanel, labFromHash } from '../../shared/labs.js';
import { AERO_LABS } from './labs/labs.js';

const DEG = Math.PI / 180;
const FLOW_BY_KIND = {
  airfoil: { L: 0.5, ReSim: 6000 }, multi: { L: 0.6, ReSim: 8000 }, car: { L: 5.0, ReSim: 10000 },
  cylinder: { L: 0.1, ReSim: 100 }, draw: { L: 0.5, ReSim: 2000 }, model: { L: 1.044, ReSim: 6000 },
};
// transitorio y ventana de promedio en longitudes de referencia recorridas por el flujo
const SETTLE = { airfoil: 4, multi: 4, car: 1.3, cylinder: 40, draw: 6, model: 1.6 };
// la circulación tarda ~3–4 cuerdas en establecerse tras un cambio (función de Wagner)
const SWEEP_SETTLE = { airfoil: 4, multi: 4, car: 1.2, cylinder: 25, draw: 4, model: 1.2 };
const SWEEP_AVG = { airfoil: 2, multi: 2, car: 0.8, cylinder: 25, draw: 3, model: 0.8 };
const RAMP = 1.0;
// parámetros del caso «Modelo 3D» que cambian la geometría del modelo (no solo el corte)
const MODEL_GEOM = ['units', 'nose', 'up', 'ride'];

const S = {
  kind: 'airfoil',
  paramsByKind: Object.fromEntries(Object.entries(DEFAULTS).map(([k, v]) => [k, { ...v, ...(k === 'draw' ? { brush: 8 } : {}) }])),
  flowByKind: JSON.parse(JSON.stringify(FLOW_BY_KIND)),
  shared: { res: 'high', U: 40, Ulat: 0.08, les: 'auto', cs: 0.1 },
  viz: { field: 0, mean: false, contrast: 1, particles: true, smoke: false, streams: false, cpArrows: false, forceArrow: true, sepMarks: true },
  running: true,
  model: null,          // modelo 3D importado (o el ejemplo)
  view3d: false,        // vista 3D del modelo en lugar del perfil 2D
  get params() { return this.paramsByKind[this.kind]; },
  get flow() { return { ...this.shared, ...this.flowByKind[this.kind] }; },
};

let gl, gpu, view, caseData, lp, monitor, sweep = null, ref = null;
let viewer = null, viewerLoading = null;
const analysis = new PlainAnalysis();
// CFD 3D
const sim3d = new Sim3D();
const analysis3d = new PlainAnalysis();
const P3 = { grid: 'mid', sym: true, ReSim: 3000, surface: true, slice: 'xz', slicePos: 0, sliceField: 'speed', streams: true };
let frame3 = 0;
let stepsPerFrame = 20, frame = 0, lastT = performance.now(), frameDt = 1 / 60, stepRate = 0;
let lastStats = null, lastSurf = null, streamCache = null, hoverPos = null, hoverVal = null;
let painting = null, dragging = null;
const charts = {};
let panels = {};

// ---------------------------------------------------------------- arranque
function boot() {
  const cv = $('#gl');
  const chk = checkWebGL2(cv);
  if (!chk.ok) return fatal(chk.reason + ' Prueba con Chrome, Edge o Firefox actualizados.');
  gl = chk.gl;
  view = new View(cv, $('#overlay'));
  monitor = new Monitor();
  try { newSolver(); } catch (e) { return fatal('No se pudo iniciar el solver en la GPU: ' + e.message); }
  rebuild({ resetFlow: true });
  buildUI();
  window.addEventListener('resize', () => { view.resize(); drawCharts(); });
  requestAnimationFrame(loop);
}

function fatal(msg) {
  const l = $('#loading');
  l.classList.add('error');
  l.innerHTML = `<h2>AeroLab no puede arrancar</h2><p>${msg}</p>`;
  console.error(msg);
}

function newSolver() {
  const r = RES[S.shared.res];
  if (gpu) gpu.dispose();
  gpu = new LBMGPU(gl, r.nx, r.ny);
  view.setDomain(r.nx, r.ny);
  view.resize();
}

/** Aplica al modelo 3D los parámetros de geometría del caso (unidades, orientación, altura). */
function syncModel() {
  const M = S.model, p = S.paramsByKind.model;
  if (!M) return false;
  const changed = M.units !== p.units || M.nose !== p.nose || M.up !== p.up || M.ride !== p.ride;
  if (changed) {
    Object.assign(M, { units: p.units, nose: p.nose, up: p.up, ride: p.ride });
    const err = M.update();
    if (err) toast(err);
    else S.flowByKind.model.L = +M.dims.length.toFixed(3);     // la longitud de referencia es la del modelo
  }
  return changed;
}

/** Reconstruye la geometría. resetFlow: reinicia el fluido; si no, el flujo continúa con la nueva máscara. */
function rebuild({ resetFlow = false } = {}) {
  const p = S.params;
  if (S.kind === 'model') {
    if (!S.model) loadExample(false);
    if (syncModel() && viewer) viewer.setModel(S.model, false);
  }
  caseData = buildCase(S.kind, gpu.nx, gpu.ny, p);
  if (S.kind === 'draw' && S.drawMask && S.drawMask.length === caseData.mask.length) { caseData.mask = S.drawMask; updateDrawRef(); }
  if (S.kind === 'draw') S.drawMask = caseData.mask;
  gpu.setMask(caseData.mask);
  gpu.setProbes(caseData.probes);
  updateLattice();
  if (resetFlow) {
    gpu.setParams({ uIn: 0 });
    gpu.reset(0);
    monitor.clear(0);
  } else {
    monitor.markChange(gpu.steps);
  }
  streamCache = null; lastSurf = null;
  refreshCaseInfo();
  if (S.kind === 'model') updateSection3D();
}

/** Contorno del corte en el visor 3D. */
function updateSection3D() {
  if (!viewer || !S.model) return;
  const p = S.paramsByKind.model;
  viewer.setSection(p.plane, p.pos, S.model.section(p.plane, p.pos).loops);
}

/** Avisa al análisis sencillo de que el usuario ha cambiado algo (no durante los barridos). */
function noteChange(keys) {
  if (sweep && sweep.running) return;
  analysis.onChange({ kind: S.kind, keys: Array.isArray(keys) ? keys : [keys] });
  updateAnalysis(true);
}

function updateLattice() {
  const f = S.flow;
  lp = latticeParams({ Uphys: f.U, Lphys: f.L, Lcells: caseData.Lref, Ulat: f.Ulat, ReSim: f.ReSim });
  const cs = f.les === 'off' ? 0 : f.les === 'on' ? f.cs : (f.ReSim > 400 ? f.cs : 0);
  gpu.setParams({ tau0: lp.tau0, cs, tauSponge: 0.35 });
  lp.cs = cs;
}

const rampSteps = () => Math.min(lp.stepsFor(RAMP), 4000);
function settleSteps() { return lp.stepsFor(SETTLE[S.kind]) + (monitor.tChange === 0 ? rampSteps() : 0); }

// ---------------------------------------------------------------- bucle
function loop(now) { tick(now); requestAnimationFrame(loop); }

/** Un fotograma: pasos del solver, lecturas, render y paneles (expuesto en window.app para las pruebas). */
function tick(now) {
  const dt = Math.min(0.25, (now - lastT) / 1000);
  lastT = now;
  frameDt += (dt - frameDt) * 0.1;
  frame++;
  if (S.view3d) { if (frame === 3) $('#loading').classList.add('hidden'); tick3D(); return; }   // el 2D espera mientras se ve el 3D
  if (S.running) {
    // rampa de arranque de la velocidad
    const ramp = rampSteps();
    const k = Math.min(1, gpu.steps / ramp);
    // perturbación transitoria de la incidencia en casos simétricos para disparar el desprendimiento
    const kicked = (S.kind === 'cylinder' || S.kind === 'draw') && gpu.steps > ramp && gpu.steps < ramp + lp.stepsFor(5) && monitor.tChange === 0;
    gpu.setParams({ uIn: lp.Ulat * (k * k * (3 - 2 * k)), kick: kicked ? 0.12 * lp.Ulat : 0 });
    gpu.step(stepsPerFrame);
    stepRate += (stepsPerFrame / Math.max(1e-3, dt) - stepRate) * 0.05;
    // Tope de pasos por fotograma (las fuerzas se leen una vez por fotograma o cada dos):
    //  · ligado al tiempo característico L/U, para que una oscilación de periodo ≈ L/(St·U) tenga ≳ 8 muestras
    //    (con 800 pasos/fotograma la calle de Kármán del cilindro quedaba submuestreada y no se detectaba);
    //  · en un barrido, para que la ventana de promedio de cada punto tenga ≳ 24 muestras.
    const spfMax = Math.min(Math.max(20, Math.floor(lp.stepsFor(0.6))), sweep && sweep.running ? Math.max(20, Math.floor(sweep.avgSteps / 24)) : 800);
    if (frameDt < 1 / 36) stepsPerFrame = Math.min(spfMax, Math.ceil(stepsPerFrame * 1.12));
    else if (frameDt > 1 / 24) stepsPerFrame = Math.max(1, Math.floor(stepsPerFrame * 0.85));
    stepsPerFrame = Math.min(stepsPerFrame, spfMax);
    if (frame % sampleEvery() === 0) sampleForces();
    if (frame % 8 === 0 && caseData.probes.length) monitor.addProbes(gpu.readProbes(), caseData.probes.length, gpu.steps, currentSettle());
    gpu.updateMean(1 - Math.exp(-stepsPerFrame / lp.stepsFor(2)));
    if (S.viz.smoke || S.viz.field === 5) gpu.advectDye(stepsPerFrame, Math.max(8, Math.round(gpu.ny / 40)));
    if (S.viz.particles) gpu.advectParticles(stepsPerFrame);
    if (sweep && sweep.running) sweep.update(gpu.steps, () => computeStats(sweep.settleSteps));
  }
  render();
  if (frame % 12 === 0) { lastStats = computeStats(); updateHUD(); }
  if (frame % 24 === 0) { lastSurf = surfaceAnalysis(caseData.probes, monitor.probeMean(), lp, caseData.Lref, S.kind); drawCharts(); }
  if (frame % 60 === 0) { updateWhy(); if (sweep) updateSweepUI(); feedAnalysis(); }
  if (frame === 3) $('#loading').classList.add('hidden');
}

function currentSettle() { return sweep && sweep.running ? sweep.settleSteps : settleSteps(); }

function sampleForces() {
  const F = gpu.readForces(caseData.ref);
  // Cm con el criterio aerodinámico: positivo = morro arriba (encabritado) = horario con el flujo hacia +x
  const c = { cl: lp.coef(F.fy), cd: lp.coef(F.fx), cm: -lp.coefM(F.mz), cl2: lp.coef(F.fy2) };
  if (!Number.isFinite(c.cl) || !Number.isFinite(c.cd) || Math.abs(c.cl) > 200 || Math.abs(c.cd) > 200) return instability();
  monitor.add(gpu.steps, c);
}

function instability() {
  const f = S.flowByKind[S.kind];
  const old = f.ReSim;
  f.ReSim = Math.max(20, Math.round(old * 0.5));
  toast(`Inestabilidad numérica a Re = ${fmtRe(old)} (τ = ${lp.tau0.toFixed(4)}). He bajado el Re simulado a ${fmtRe(f.ReSim)} y reiniciado el flujo. Para más Re, sube la resolución o activa la LES.`);
  if (sweep) { sweep.stop(); sweep = null; }
  rebuild({ resetFlow: true });
  panels.flow && panels.flow.render();
}

/** Cada cuántos fotogramas se leen las fuerzas: en cada uno si los pasos por fotograma son muchos. */
const sampleEvery = () => (stepsPerFrame >= 64 ? 1 : 2);

function computeStats(settle = currentSettle()) {
  const dtStep = Math.max(10, Math.round(stepsPerFrame * sampleEvery()));
  return monitor.stats(settle, { Lref: caseData.Lref, U: lp.Ulat, dtStep });
}

// ---------------------------------------------------------------- render
function fieldView() {
  const F = FIELDS[S.viz.field];
  const c = S.viz.contrast;
  let range = F.range.slice(), mid = F.mid;
  if (F.cmap === 1) range = [range[0] / c, range[1] / c];
  else if (F.key !== 'dye') range = [range[0], range[1] / c];
  return { F, range, mid };
}

function render() {
  view.resize();
  const { F, range, mid } = fieldView();
  gpu.derive(S.viz.mean, lp.Ulat, caseData.Lref);
  const sv = view.shaderView();
  gpu.render({
    origin: sv.origin, cpp: sv.cpp, field: F.id, cmap: F.cmap, range, mid,
    dyeAlpha: S.viz.smoke ? 0.75 : 0, particles: S.viz.particles && F.key !== 'dye', pSize: Math.max(1.2, 1.3 * view.dpr), pColor: [1, 1, 1, 0.38],
    bg: [0.03, 0.035, 0.05], solid: [0.32, 0.35, 0.40],
  }, sv.W, sv.H);
  if (S.viz.streams && (frame % 30 === 1 || !streamCache)) computeStreamlines();
  const st = lastStats;
  const surf = lastSurf;
  const sepMarks = [];
  if (S.viz.sepMarks && surf) {
    for (const s of surf.seps) {
      const pr = caseData.probes.filter(q => q.elem === s.elem && q.side === s.side).reduce((b, q) => (!b || Math.abs(q.s - s.s) < Math.abs(b.s - s.s) ? q : b), null);
      if (pr) sepMarks.push({ x: pr.x, y: pr.y, label: 'separación' });
    }
  }
  view.drawOverlay({
    bodies: caseData.bodies, groundY: caseData.groundY, movingGround: S.params.ground === 'moving' || (S.kind === 'car' && S.params.ground !== 'fixed'),
    streamlines: S.viz.streams ? streamCache : null,
    probes: caseData.probes, cp: surf ? surf.cp : null, cpArrows: S.viz.cpArrows, cpScale: 2,
    sepMarks,
    force: S.viz.forceArrow && st && Number.isFinite(st.cl) ? { x: caseData.ref[0], y: caseData.ref[1], cl: st.cl, cd: st.cd } : null,
    scale: { dx: lp.dx },
    brush: S.kind === 'draw' && hoverPos ? { x: hoverPos[0], y: hoverPos[1], r: S.params.brush, erase: hoverPos.erase } : null,
    font: css('--font'),
    colors: { outline: 'rgba(235,240,250,.85)', stream: 'rgba(255,255,255,.55)', ground: 'rgba(255,179,71,.8)', sep: '#ff6b6b', suction: 'rgba(79,179,255,.9)', pressure: 'rgba(255,140,90,.9)', lift: '#47d18c', drag: '#ffb347' },
  });
  if (hoverPos && frame % 6 === 0) hoverVal = gpu.readDerivedAt(hoverPos[0], hoverPos[1]);
  updateHover();
}

function computeStreamlines() {
  const fld = gpu.readDownsampled(4, S.viz.mean);
  const { nx, ny } = gpu;
  const seeds = [];
  const n = 46;
  for (let k = 0; k < n; k++) seeds.push([2, 2 + (ny - 4) * (k + 0.5) / n, 1]);
  // semillas extra alrededor del cuerpo, integradas en ambos sentidos (recirculación)
  let bx0 = Infinity, bx1 = -Infinity, by0 = Infinity, by1 = -Infinity;
  for (const b of caseData.bodies) for (const q of b.pts) { bx0 = Math.min(bx0, q[0]); bx1 = Math.max(bx1, q[0]); by0 = Math.min(by0, q[1]); by1 = Math.max(by1, q[1]); }
  if (Number.isFinite(bx0)) {
    const h = by1 - by0;
    for (let k = 0; k < 12; k++) {
      const y = by0 - 0.3 * h + 1.6 * h * (k + 0.5) / 12, x = bx1 + 0.15 * (bx1 - bx0);
      seeds.push([x, y, 1], [x, y, -1]);
    }
  }
  streamCache = streamlines(fld, nx, ny, seeds, { step: 1.5, maxLen: 2.5 * nx });
}

// ---------------------------------------------------------------- HUD
function updateHUD() {
  const st = lastStats;
  const k = S.kind;
  const name = k === 'model' && S.model ? `${S.model.name} · ${S.params.plane === 'xz' ? `corte a y = ${fmt(S.params.pos, 3)} m` : `corte a z = ${fmt(S.params.pos, 3)} m`}` : CASES[k].name;
  const load = k === 'car' || k === 'model' || S.params.inverted;
  const rows = [];
  const r = (lab, v) => rows.push(`<div class="row"><span class="lab">${lab}</span><span class="mono">${v}</span></div>`);
  const mean = st && st.settled && Number.isFinite(st.cl);
  const live = monitor.cl.length ? monitor.cl[monitor.cl.length - 1] : NaN, liveD = monitor.cd.length ? monitor.cd[monitor.cd.length - 1] : NaN;
  const cl = mean ? st.cl : live, cd = mean ? st.cd : liveD;
  r(load ? 'Cl (− = carga)' : 'Cl', fmt(cl) + (mean && st.clStd > 0.005 ? ` ±${fmt(st.clStd, 3)}` : ''));
  r('Cd', fmt(cd, 4));
  if (mean) r(k === 'car' ? 'Cm (eje del.)' : k === 'cylinder' ? 'Cm (centro)' : 'Cm c/4', fmt(st.cm));
  if (Number.isFinite(cl / cd)) r(load ? '−L/D' : 'L/D', fmt((load ? -1 : 1) * cl / cd, 1));
  if (k === 'multi' && mean) r('Cl flap', fmt(st.cl2));
  if ((k === 'car' || (k === 'model' && caseData.axles)) && mean) {
    const bal = carBalance(st);
    r('Carga', `${fmt(-st.cl * lp.q * lp.Lphys, 0)} N/m`);
    r('Reparto del.', -st.cl > 0.02 ? `${fmt(100 * bal.front, 1)} %` : '— (no hay carga)');
  }
  if (st && st.periodic) r('St', `${fmt(st.St)} · ${fmt(lp.hz(st.fLat), 1)} Hz`);
  const prog = st ? st.progress : 0;
  $('#hudL').innerHTML = `<div class="big">${name}</div>${rows.join('')}
    <div class="muted small">${mean ? `media de ${fmt(st.window * lp.Ulat / caseData.Lref, 1)} L/U` : (sweep && sweep.running ? 'barrido en curso…' : 'transitorio… (valores instantáneos)')}</div>
    <div class="bar"><i style="width:${(100 * prog).toFixed(0)}%"></i></div>`;
  const tPhys = gpu.steps * lp.dt;
  $('#hudR').innerHTML = `<div class="row"><span class="lab">Re real</span><span class="mono">${fmtRe(lp.RePhys)}</span></div>
    <div class="row"><span class="lab">Re simulado</span><span class="mono">${fmtRe(lp.ReSim)}</span></div>
    <div class="row"><span class="lab">τ · Ma red</span><span class="mono">${lp.tau0.toFixed(4)} · ${lp.Ma.toFixed(2)}</span></div>
    <div class="row"><span class="lab">Δx · Δt</span><span class="mono">${fmtLen(lp.dx)} · ${fmtTime(lp.dt)}</span></div>
    <div class="row"><span class="lab">t físico</span><span class="mono">${fmtTime(tPhys)} (${fmt(gpu.steps * lp.Ulat / caseData.Lref, 1)} L/U)</span></div>`;
  $('#perf').textContent = `${Math.round(stepRate)} pasos/s · ${(stepRate * gpu.nx * gpu.ny / 1e6).toFixed(0)} MLUPS · ${stepsPerFrame}/fot.`;
  updateLegend();
}

const fmtLen = m => (m >= 0.01 ? `${(m * 100).toFixed(2)} cm` : `${(m * 1000).toFixed(2)} mm`);
const fmtTime = s => (s >= 1 ? `${s.toFixed(2)} s` : s >= 1e-3 ? `${(s * 1e3).toFixed(1)} ms` : `${(s * 1e6).toFixed(1)} µs`);

function carBalance(st) {
  if (!caseData.axles) return { front: NaN };
  const L = caseData.Lref, wb = caseData.axles.wb;
  const rr = st.cm * L / wb; // reacción trasera (coeficiente); Mz antihorario = −Cm
  const down = -st.cl;
  return { front: (down - rr) / down, rear: rr / down };
}

// colormaps en JS para la leyenda (mismos polinomios que el shader)
function viridis(t) {
  t = Math.max(0, Math.min(1, t));
  const c = [[0.2777, 0.0054, 0.3341], [0.1051, 1.4046, 1.3846], [-0.3309, 0.2148, 0.0951], [-4.6342, -5.7991, -19.3324], [6.2283, 14.1799, 56.6906], [4.7764, -13.7451, -65.3530], [-5.4355, 4.6459, 26.3124]];
  return [0, 1, 2].map(i => { let v = c[6][i]; for (let k = 5; k >= 0; k--) v = c[k][i] + t * v; return Math.round(255 * Math.max(0, Math.min(1, v))); });
}
function diverging(t) {
  t = Math.max(0, Math.min(1, t));
  const C = [[0.75, 0.93, 1.00], [0.16, 0.47, 0.92], [0.06, 0.07, 0.10], [0.86, 0.22, 0.16], [1.00, 0.88, 0.55]];
  const k = Math.min(3, Math.floor(t * 4)), u = t * 4 - k;
  return C[k].map((v, i) => Math.round(255 * (v + (C[k + 1][i] - v) * u)));
}

function updateLegend() {
  const { F, range, mid } = fieldView();
  const stops = [];
  for (let k = 0; k <= 10; k++) {
    const t = k / 10;
    const c = F.key === 'dye' ? [Math.round(10 + 232 * t), Math.round(13 + 234 * t), Math.round(20 + 235 * t)] : F.cmap === 0 ? viridis(t) : diverging(t);
    stops.push(`rgb(${c.join(',')}) ${t * 100}%`);
  }
  const conv = v => {
    if (F.scale === 'U') return `${(v * lp.Uphys).toFixed(0)}`;
    if (F.scale === 'q') return `${v.toFixed(1)}`;
    if (F.scale === 'w') return `${(v * lp.Uphys / lp.Lphys).toFixed(0)}`;
    return v.toFixed(1);
  };
  const vals = F.cmap === 1 && mid !== undefined ? [range[0], (range[0] + mid) / 2, mid, (mid + range[1]) / 2, range[1]] : [0, 0.25, 0.5, 0.75, 1].map(t => range[0] + t * (range[1] - range[0]));
  const unit = F.scale === 'q' ? `Cp (×${lp.q.toFixed(0)} Pa = p − p∞)` : F.unit;
  $('#legend').innerHTML = `<div>${F.label}${S.viz.mean ? ' · media temporal' : ''}</div><div class="grad" style="background:linear-gradient(90deg,${stops.join(',')})"></div>
    <div class="ticks mono">${vals.map(v => `<span>${conv(v)}</span>`).join('')}</div><div class="muted">${unit}</div>`;
}

function updateHover() {
  const h = $('#hover');
  if (!hoverPos || !hoverVal || hoverPos.screen == null) { h.style.display = 'none'; return; }
  const [sp, ux, uy, cp, w, solid] = hoverVal;
  const xm = (hoverPos[0] - caseData.ref[0]) * lp.dx, ym = (hoverPos[1] - (caseData.groundY ?? caseData.ref[1])) * lp.dx;
  h.textContent = solid > 0.5 ? 'sólido' : `x ${xm.toFixed(3)} m  y ${ym.toFixed(3)} m\n|u| ${(sp * lp.Uphys).toFixed(1)} m/s  (uₓ ${(ux * lp.Uphys).toFixed(1)}, u_y ${(uy * lp.Uphys).toFixed(1)})\nCp ${cp.toFixed(2)}  p−p∞ ${(cp * lp.q).toFixed(0)} Pa\nω ${(w * lp.Uphys / lp.Lphys).toFixed(0)} 1/s`;
  h.style.display = 'block';
  const [px, py] = hoverPos.screen;
  h.style.left = Math.min(view.w - 220, px + 14) + 'px';
  h.style.top = Math.min(view.h - 70, py + 14) + 'px';
}

// ---------------------------------------------------------------- gráficas
function drawCharts() {
  const st = lastStats || computeStats();
  const L = caseData.Lref, U = lp.Ulat;
  const tc = monitor.t.map(t => t * U / L);
  const settleMark = (monitor.tChange + currentSettle()) * U / L;
  const n0 = Math.max(0, tc.length - 1500);
  charts.coef.set([
    { x: tc.slice(n0), y: monitor.cl.slice(n0), color: css('--accent'), label: 'Cl' },
    { x: tc.slice(n0), y: monitor.cd.slice(n0).map(v => 10 * v), color: css('--accent-2'), label: 'Cd ×10' },
    ...(S.kind === 'multi' ? [{ x: tc.slice(n0), y: monitor.cl2.slice(n0), color: css('--violet'), label: 'Cl flap', width: 1 }] : []),
  ], { marks: [{ x: settleMark, label: 'fin transitorio', color: css('--fg-3') }], hlines: st.settled && Number.isFinite(st.cl) ? [{ y: st.cl, color: 'rgba(79,179,255,.5)' }] : [] });

  // Cp
  const surf = lastSurf;
  const series = [];
  const sideCol = { '1': css('--accent'), '-1': css('--accent-2') };
  const names = caseData.sideNames || ['', ''];
  if (surf) {
    for (const sd of Object.values(surf.sides)) {
      series.push({ x: sd.pts.map(q => q.s), y: sd.pts.map(q => -q.cp), color: sd.elem > 0 ? (sd.side === 1 ? css('--violet') : '#ff9f7a') : sideCol[sd.side],
        label: sd.elem === 0 ? names[sd.side === 1 ? 0 : 1] : null, width: 1.5 });
    }
  }
  if (ref && ref.kind === S.kind && ref.cp) for (const sd of ref.cp) series.push({ x: sd.s, y: sd.cp.map(v => -v), color: 'rgba(200,210,230,.55)', dash: true, width: 1.2, label: sd.first ? 'referencia' : null });
  const pm = monitor.probeMean();
  charts.cp.set(series, { title: `−Cp en la superficie${pm && pm.mean ? ' (media)' : ' (instantáneo)'}`, xLabel: caseData.sAxis, empty: S.kind === 'draw' ? 'Sin sondas en el dibujo libre' : 'Esperando datos…' });

  // espectro
  if (st.spec && st.spec.f.length) {
    const xs = st.spec.f.map(fq => fq * L / U);
    const cut = xs.findIndex(v => v > 1.2);
    const end = cut > 0 ? cut : xs.length;
    charts.spec.set([{ x: xs.slice(1, end), y: st.spec.a.slice(1, end), color: css('--good'), label: 'amplitud de Cl' }],
      { title: 'Espectro de Cl', xLabel: 'St = f·L/U', marks: st.periodic ? [{ x: st.St, label: `St ${st.St.toFixed(3)} · ${lp.hz(st.fLat).toFixed(1)} Hz`, color: css('--fg'), row: 2 }] : [] });
  } else charts.spec.set([], { title: 'Espectro de Cl', empty: 'Se calcula tras el transitorio' });

  drawSweepChart();
}

function drawSweepChart() {
  const res = sweep ? sweep.results : [];
  const series = [];
  const spec = sweep ? sweep.spec : null;
  if (res.length) {
    series.push({ x: res.map(r => r.x), y: res.map(r => r.cl), color: css('--accent'), label: 'Cl', points: true });
    series.push({ x: res.map(r => r.x), y: res.map(r => 10 * r.cd), color: css('--accent-2'), label: 'Cd ×10', points: true });
    if (S.kind === 'multi') series.push({ x: res.map(r => r.x), y: res.map(r => r.cl2), color: css('--violet'), label: 'Cl flap', points: true, width: 1 });
    if (spec && spec.key === 'alpha' && S.params.naca) {
      const a0 = alpha0(S.params.naca), sg = S.params.inverted ? -1 : 1;
      const xs = [res[0].x, sweep.values[sweep.values.length - 1]];
      series.push({ x: xs, y: xs.map(a => sg * 2 * Math.PI * (a * DEG - a0)), color: css('--fg-3'), dash: true, label: '2π(α−α0)' });
    }
    if (spec && spec.key === 'spin') {
      const xs = [0, sweep.values[sweep.values.length - 1]];
      series.push({ x: xs, y: xs.map(s => 2 * Math.PI * s), color: css('--fg-3'), dash: true, label: 'potencial 2πωR/U' });
    }
  }
  if (ref && ref.sweep && ref.kind === S.kind && (!spec || ref.sweep.key === spec.key)) {
    series.push({ x: ref.sweep.results.map(r => r.x), y: ref.sweep.results.map(r => r.cl), color: 'rgba(200,210,230,.55)', dash: true, label: 'Cl ref.' });
  }
  charts.sweep.set(series, { title: spec ? `Barrido: ${spec.label}` : 'Barrido paramétrico', xLabel: spec ? spec.label : '', empty: 'Lanza un barrido en la pestaña Caso' });
}

// ---------------------------------------------------------------- «¿Por qué?» y comparación
function whyContext() {
  const st = lastStats || computeStats();
  const surf = lastSurf;
  const withAxles = S.kind === 'car' || (S.kind === 'model' && caseData.axles);
  return { kind: S.kind, params: S.params, lp, st, surf, caseInfo: caseData.info, car: withAxles && st.settled ? carBalance(st) : null };
}

// ---------------------------------------------------------------- análisis en palabras sencillas
/** Estado estable para el análisis: coeficientes medios con al menos ~1 L/U de promedio. */
function feedAnalysis() {
  const st = lastStats;
  if (!st || !st.settled || sweep && sweep.running || !Number.isFinite(st.cl)) { updateAnalysis(); return; }
  if (st.window * lp.Ulat / caseData.Lref < 0.8) { updateAnalysis(); return; }
  const ctx = whyContext();
  analysis.onSettled({
    dim: 2, kind: S.kind, params: JSON.parse(JSON.stringify(S.params)), flow: { ...S.flow }, lp,
    res: summarize(ctx), clStd: st.clStd, surf: lastSurf ? { seps: lastSurf.seps, cpMin: lastSurf.cpMin, cpMinAt: lastSurf.cpMinAt } : null,
    fHz: st.periodic ? lp.hz(st.fLat) : NaN,
  });
  updateAnalysis();
}

function updateAnalysis(force = false) {
  if (!force && !$('#tab-ana').classList.contains('active')) return;
  if (S.view3d) {
    const r = sim3d.results();
    $('#anaBody').innerHTML = `<p class="muted small"><b>Análisis del CFD 3D.</b> Vuelve a «Perfil 2D» para ver el del corte.</p>` +
      (r ? analysis3d.render({ progress: r.progress }) : '<p class="muted">Lanza la simulación 3D desde el panel Caso para ver aquí la interpretación del flujo.</p>');
  } else $('#anaBody').innerHTML = analysis.render(lastStats);
}

function updateWhy(force = false) {
  const tab = $('#tab-why');
  if (!force && !tab.classList.contains('active')) return;
  $('#whyBody').innerHTML = explain(whyContext(), ref);
  if ($('#tab-cmp').classList.contains('active')) panels.cmp.renderTable();
}

function captureImage(w = 560) {
  const src = $('#gl'), ov = $('#overlay');
  const h = Math.round(w * src.height / src.width);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.drawImage(src, 0, 0, w, h);
  ctx.drawImage(ov, 0, 0, w, h);
  return c.toDataURL('image/jpeg', 0.85);
}

function paramSummary() {
  const p = S.params;
  const keys = { airfoil: ['naca', 'alpha', 'hc'], multi: ['alpha', 'flapAngle', 'gap', 'hc'], car: ['rideF', 'rideR', 'diffAngle', 'rearAngle'], cylinder: ['spin'], draw: [], model: ['pos', 'ride'] }[S.kind];
  return keys.filter(k => k !== 'hc' || (p.ground && p.ground !== 'none')).map(k => `${(PARAM_LABELS[k] || [k])[0].split(' ').slice(-1)[0]} ${p[k]}${(PARAM_LABELS[k] || ['', ''])[1] === '°' ? '°' : ''}`).join(', ') || 'Re ' + fmtRe(lp.ReSim);
}

function snapshot() {
  const ctx = whyContext();
  const cp = lastSurf ? Object.values(lastSurf.sides).map((sd, i) => ({ s: sd.pts.map(q => q.s), cp: sd.pts.map(q => q.cp), first: i === 0 })) : null;
  return {
    kind: S.kind, params: JSON.parse(JSON.stringify(S.params)), flow: { ...S.flow }, results: summarize(ctx), cp,
    sweep: sweep && sweep.results.length ? { key: sweep.spec.key, results: sweep.results.map(r => ({ ...r })) } : null,
    image: captureImage(560), thumb: captureImage(128),
  };
}

// ---------------------------------------------------------------- interfaz
function buildUI() {
  const seg = $('#caseSeg');
  for (const [k, c] of Object.entries(CASES)) {
    seg.append(el('button', { 'data-case': k, class: k === S.kind ? 'active' : '', onclick: () => setKind(k) }, c.short));
  }
  $('#playBtn').addEventListener('click', togglePlay);
  $('#resetBtn').addEventListener('click', () => { rebuild({ resetFlow: true }); toast('Flujo reiniciado'); });
  $('#helpBtn').addEventListener('click', () => $('#help').showModal());
  $('#helpClose').addEventListener('click', () => $('#help').close());
  $$('.tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

  charts.coef = new LineChart($('#chCoef'), { title: 'Coeficientes', xLabel: 't·U/L', robust: true });
  charts.cp = new LineChart($('#chCp'), {});
  charts.spec = new LineChart($('#chSpec'), {});
  charts.sweep = new LineChart($('#chSweep'), {});

  panels.cmp = new ComparePanel($('#tab-cmp'), {
    snapshot, paramSummary, captureImage,
    currentSummary: () => summarize(whyContext()),
    onRefChanged: r => { ref = r; updateWhy(true); drawCharts(); },
  });
  panels.vlm = new VLMPanel($('#tab-vlm'), { state: S, currentSummary: () => summarize(whyContext()) });
  // prácticas guiadas: adaptador con el solver real (shared/labs.js + src/labs/labs.js)
  panels.labs = new LabsPanel($('#tab-labs'), { labs: AERO_LABS, api: labApi(), module: 'aerolab' });
  setInterval(() => panels.labs.tick(), 500);
  const openLabFromHash = () => { if (location.hash === '#ala3d') { showTab('vlm'); return; } const id = labFromHash(AERO_LABS); if (id) { showTab('labs'); panels.labs.open(id); } };   // #ala3d: viene de VD-Sim
  window.addEventListener('hashchange', openLabFromHash);
  openLabFromHash();
  $$('#viewSeg button').forEach(b => b.addEventListener('click', () => setView3D(b.dataset.v === '3d')));
  renderCasePanel();
  renderFlowPanel();
  renderVizPanel();
  bindViewEvents();
  bindDrop();
  document.addEventListener('keydown', onKey);
  updateAnalysis(true);
}

/** Cambia una condición del flujo (como el panel Flujo). */
function setFlowKey(k, v) {
  if (k === 'L' || k === 'ReSim') S.flowByKind[S.kind][k] = v; else S.shared[k] = v;
  if (k === 'res') { newSolver(); rebuild({ resetFlow: true }); } else { updateLattice(); monitor.markChange(gpu.steps); }
  renderFlowPanel();
}

/** Lo que las prácticas guiadas pueden leer y hacer en AeroLab. */
function labApi() {
  return {
    kind: () => S.kind, params: () => S.params, flow: () => S.flow,
    setKind: k => { if (S.view3d) setView3D(false); if (S.kind !== k) setKind(k); },
    setParams: o => { Object.assign(S.params, o); rebuild({ resetFlow: 'ground' in o }); renderCasePanel(); noteChange(Object.keys(o)); updateWhy(true); },
    setFlow: o => { for (const [k, v] of Object.entries(o)) setFlowKey(k, v); },
    viz: () => S.viz,
    setViz: o => { Object.assign(S.viz, o); if ('field' in o) S.vizUserSet = true; renderVizPanel(); updateLegend(); },
    sweepCfg: (key, from, to, n) => { const spec = SWEEPABLE[S.kind].find(s => s.key === key); S.sweepCfg = { kind: S.kind, ...spec, from, to, n }; renderCasePanel(); },
    startSweep: () => { if (sweep && sweep.running) stopSweep(); startSweep(); },
    sweep: () => sweep, stats: () => (lp && monitor ? (lastStats = computeStats()) : null), hz: fLat => lp.hz(fLat), info: () => caseData.info,   // estadísticas al día (tras un cambio vuelven a «no asentado»)
    view3d: () => S.view3d,
    resetFlow: () => rebuild({ resetFlow: true }),
    vlm: () => panels.vlm, setVLM: o => { Object.assign(panels.vlm.p, o); panels.vlm.render(); },
  };
}

function showTab(t) {
  $$('.tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === t));
  $$('.tab').forEach(d => d.classList.toggle('active', d.id === 'tab-' + t));
  if (t === 'why') updateWhy(true);
  if (t === 'cmp') panels.cmp.renderPair(true);
  if (t === 'vlm') panels.vlm.solve();
  if (t === 'ana') updateAnalysis(true);
}

// ---------------------------------------------------------------- modelo 3D: importar, ejemplo y vista 3D
function adoptModel(M, { ride = M.ride } = {}) {
  S.model = M;
  setActiveModel(M);
  Object.assign(S.paramsByKind.model, { units: M.units, nose: M.nose, up: M.up, ride, pos: 0, plane: S.paramsByKind.model.plane || 'xz' });
  M.ride = ride; M.update();
  S.flowByKind.model.L = +M.dims.length.toFixed(3);
  if (viewer) viewer.setModel(M);
}

function loadExample(announce = true) {
  adoptModel(new Model3D(ahmedBody(25), 'Cuerpo de Ahmed 25°', { ride: 50 }), { ride: 50 });
  if (announce) {
    if (S.kind !== 'model') setKind('model');
    else { rebuild({ resetFlow: true }); renderCasePanel(); renderFlowPanel(); }
    noteChange('model');
    toast('Cargado el cuerpo de Ahmed (25°): la geometría de referencia clásica de la aerodinámica del automóvil.');
  }
}

async function importFile(file) {
  if (!file) return;
  toast(`Leyendo ${file.name}…`);
  await new Promise(r => setTimeout(r, 30));
  try {
    const mesh = parseMesh(await file.arrayBuffer(), file.name);
    if (!mesh.tris.length) throw new Error('el archivo no contiene triángulos');
    const M = new Model3D(mesh, file.name.replace(/\.[^.]+$/, ''));
    adoptModel(M, { ride: 0 });
    if (S.kind !== 'model') setKind('model');
    else { rebuild({ resetFlow: true }); renderCasePanel(); renderFlowPanel(); }
    noteChange('model');
    const st = M.stats, d = M.dims;
    toast(`${file.name}: ${st.nTri.toLocaleString('es-ES')} triángulos, ${d.length.toFixed(2)} × ${d.width.toFixed(2)} × ${d.height.toFixed(2)} m.` +
      (st.watertight ? '' : ` ⚠ La malla tiene ${st.open} bordes abiertos: los cortes pueden quedar incompletos.`) +
      (d.length > 20 || d.length < 0.01 ? ' Revisa las unidades en el panel Caso.' : ''));
  } catch (e) {
    toast('No se pudo importar: ' + (e.message || e));
  }
}

function bindDrop() {
  const wrap = $('#viewWrap'), hint = $('#dropHint');
  wrap.addEventListener('dragover', e => { e.preventDefault(); hint.classList.add('show'); });
  wrap.addEventListener('dragleave', e => { if (!wrap.contains(e.relatedTarget)) hint.classList.remove('show'); });
  wrap.addEventListener('drop', e => { e.preventDefault(); hint.classList.remove('show'); importFile(e.dataTransfer.files && e.dataTransfer.files[0]); });
}

async function ensureViewer() {
  if (viewer) return viewer;
  if (!viewerLoading) viewerLoading = import('./render/viewer3d.js').then(m => { viewer = new m.Viewer3D($('#gl3d')); if (S.model) viewer.setModel(S.model); updateSection3D(); return viewer; });
  return viewerLoading;
}

async function setView3D(on) {
  if (on && S.kind !== 'model') return;
  S.view3d = on;
  $$('#viewSeg button').forEach(b => b.classList.toggle('active', (b.dataset.v === '3d') === on));
  $('#viewWrap').classList.toggle('v3d', on);
  $('#gl3d').hidden = !on;
  if (on) {
    try { await ensureViewer(); viewer.resize(); updateSection3D(); }
    catch (e) { toast('No se pudo cargar el visor 3D (Three.js): ' + (e.message || e)); setView3D(false); }
  }
  if (!on && sim3d.state === 'running') sim3d.pause(true);     // el 3D se detiene al volver al 2D (comparten la GPU)
  if (S.kind === 'model') renderCasePanel();
  update3DHUD();
  if (on) { drawCharts3D(); update3DLayers(); } else drawCharts();
  updateAnalysis(true);
}

// ---------------------------------------------------------------- CFD 3D del modelo
async function start3D(keys = null) {
  if (!S.model) return;
  const p = S.paramsByKind.model, f = S.flow;
  if (keys) { analysis3d.onChange({ kind: 'model3d', keys }); updateAnalysis(true); }
  else analysis3d.clear();
  renderCasePanel();
  try {
    await sim3d.start(S.model, { grid: P3.grid, sym: P3.sym, ground: p.ground, U: f.U, ReSim: P3.ReSim, Ulat: f.Ulat, cs: f.cs, axleF: p.axleF, axleR: p.axleR });
    sim3d.onField = () => update3DLayers();
    toast(`CFD 3D en marcha: ${sim3d.dom.nx}×${sim3d.dom.ny}×${sim3d.dom.nz} = ${(sim3d.dom.N / 1e6).toFixed(2)} M celdas${P3.sym ? ' (media maqueta)' : ''}.` +
      (sim3d.reClamped ? ` He limitado el Re simulado a ${sim3d.reClamped} para que el cálculo sea estable con esta malla (más Re necesita una malla más fina).` : ''));
  } catch (e) { toast(e.message || String(e)); }
  renderCasePanel(); update3DHUD();
}

function tick3D() {
  frame3++;
  sim3d.tick();
  if (frame3 % 15 === 0) update3DHUD();
  if (frame3 % 30 === 0) { drawCharts3D(); feedAnalysis3D(); }
}

function update3DHUD() {
  const h = $('#hud3d');
  h.hidden = !S.view3d;
  if (!S.view3d) return;
  const r = sim3d.results(), M = S.model;
  if (!r) {
    h.innerHTML = `<div class="big">CFD 3D</div><div class="muted small">${sim3d.state === 'error' || sim3d.state === 'starting' ? sim3d.msg : 'Pulsa «Simular en 3D» en el panel Caso para calcular el flujo alrededor del modelo.'}</div>`;
    return;
  }
  const rw = (lab, v) => `<div class="row"><span class="lab">${lab}</span><span class="mono">${v}</span></div>`;
  const live = !r.settled;
  h.innerHTML = `<div class="big">CFD 3D · ${M.name}</div>` +
    rw('Cd', fmt(r.cd, 3)) + rw('Cl (− = carga)', fmt(r.cl, 3) + (Number.isFinite(r.clStd) && r.settled ? ` ±${fmt(r.clStd, 3)}` : '')) +
    rw('CdA · ClA', `${fmt(r.CdA, 4)} · ${fmt(r.ClA, 4)} m²`) +
    rw('Resistencia', `${fmt(r.drag, 0)} N`) + rw(r.cl < 0 ? 'Carga' : 'Sustentación', `${fmt(Math.abs(r.lift), 0)} N`) +
    (r.cl < 0 && Number.isFinite(r.front) && sim3d.groundMode ? rw('Reparto del.', `${fmt(100 * r.front, 1)} %`) : '') +
    rw('Re real · sim.', `${fmtRe(r.lp.RePhys)} · ${fmtRe(r.lp.ReSim)}`) +
    rw('Malla', `${r.dom.nx}×${r.dom.ny}×${r.dom.nz} (${(r.dom.N / 1e6).toFixed(2)} M)`) +
    rw('Bloqueo del túnel', `${fmt(100 * r.blockage, 1)} %`) +
    rw('Velocidad', `${Math.round(r.stepRate)} pasos/s · ${(r.stepRate * r.dom.N / 1e6).toFixed(0)} MLUPS`) +
    `<div class="muted small">${sim3d.state === 'error' ? sim3d.msg : sim3d.state === 'paused' ? 'en pausa' : live ? `transitorio (${Math.round(100 * r.progress)} %): valores instantáneos` : 'medias tras el transitorio'} · a ${fmt(S.flow.U, 0)} m/s</div>` +
    `<div class="bar"><i style="width:${(100 * r.progress).toFixed(0)}%"></i></div>`;
}

function drawCharts3D() {
  const r = sim3d.results();
  if (!r) return;
  const H = sim3d.hist, Lc = sim3d.cellsPerL, U = sim3d.lp.Ulat;
  const t = H.t.map(v => v * U / Lc);
  charts.coef.set([
    { x: t, y: H.cl, color: css('--accent'), label: 'Cl' },
    { x: t, y: H.cd.map(v => 10 * v), color: css('--accent-2'), label: 'Cd ×10' },
  ], { title: 'Coeficientes 3D', xLabel: 't·U/L', marks: [{ x: sim3d.settleSteps() * U / Lc, label: 'fin transitorio', color: css('--fg-3') }] });
  if (r.dist) charts.cp.set([
    { x: r.dist.x, y: r.dist.down, color: css('--accent'), label: 'carga (N/m)' },
    { x: r.dist.x, y: r.dist.drag, color: css('--accent-2'), label: 'resistencia (N/m)' },
  ], { title: 'Dónde nace la fuerza a lo largo del modelo', xLabel: 'x / L (0 = morro)' });
  else charts.cp.set([], { title: 'Dónde nace la fuerza a lo largo del modelo', empty: 'Se calcula tras el transitorio' });
  charts.spec.set([], { title: 'Espectro', empty: 'Solo en el CFD 2D' });
}

function feedAnalysis3D() {
  const r = sim3d.results();
  if (!r || !r.settled) { updateAnalysis(); return; }
  const extra = [];
  if (r.dist) {
    const D = r.dist.thirdsDown, tot = D[0] + D[1] + D[2], dr = r.dist.thirdsDrag, tdr = dr[0] + dr[1] + dr[2];
    const parts = ['la parte delantera', 'la zona central', 'la parte trasera'];
    const list = a => (a.length > 1 ? a.slice(0, -1).join(', ') + ' y ' + a[a.length - 1] : a[0]);
    const big = v => Math.abs(v) >= Math.max(1, 0.05 * Math.abs(tot));
    if (Math.abs(tot) > 1) {
      const zones = D.map((v, k) => (big(v) ? `${parts[k]} ${v >= 0 ? 'empuja hacia abajo' : 'tira hacia arriba'} con ${fmt(Math.abs(v), 0)} N` : null)).filter(Boolean);
      const small = D.map((v, k) => (big(v) ? null : parts[k])).filter(Boolean);
      const neg = D.map((v, k) => (v < 0 && big(v) ? parts[k] : null)).filter(Boolean);
      extra.push(`Por zonas (de delante a atrás): ${list(zones)}${small.length ? `; ${list(small)} apenas aporta${small.length > 1 ? 'n' : ''}` : ''}.${neg.length ? ` En ${list(neg)} el aire levanta el modelo: ahí está el margen de mejora.` : ''}`);
    }
    if (tdr > 0) { const k = dr.indexOf(Math.max(...dr)); extra.push(`El ${fmt(100 * dr[k] / tdr, 0)} % de la resistencia nace en ${parts[k]}${k === 2 ? ': es la estela, el aire que se suelta detrás y deja una zona de baja presión' : k === 0 ? ': es el aire que choca de frente' : ''}.`); }
  }
  extra.push(`Área frontal ${fmt(r.Aref, 4)} m² (la del modelo convertido en celdas). El modelo tapa el ${fmt(100 * r.blockage, 1)} % de la sección del túnel virtual: eso acelera algo el aire a su alrededor y sube un poco las fuerzas, como en un túnel real pequeño.`);
  analysis3d.onSettled({
    dim: 3, kind: 'model3d', params: { ...JSON.parse(JSON.stringify(S.paramsByKind.model)), grid3: P3.grid, sym: P3.sym }, flow: { ...S.flow, ReSim: P3.ReSim },
    lp: r.lp, Aref: r.Aref, res: { cl: r.cl, cd: r.cd, balance: r.cl < 0 && sim3d.groundMode ? r.front : NaN, sep: NaN, St: NaN, cpMin: NaN }, clStd: r.clStd, surf: null, extra,
  });
  updateAnalysis();
}

const cmapRGB = (v, field) => (field === 'cp' ? diverging(v) : viridis(v));

function update3DLayers() {
  if (!viewer || !sim3d.field || !S.model) return;
  if (P3.surface) {
    const cp = sim3d.surfaceCp(S.model), rgb = new Float32Array(cp.length * 3);
    for (let v = 0; v < cp.length; v++) {
      const c = Number.isFinite(cp[v]) ? diverging((cp[v] + 1.5) / 2.5) : [158, 158, 158];
      rgb[3 * v] = (c[0] / 255) ** 2.2; rgb[3 * v + 1] = (c[1] / 255) ** 2.2; rgb[3 * v + 2] = (c[2] / 255) ** 2.2;
    }
    viewer.setVertexColors(rgb);
  } else viewer.setVertexColors(null);
  const V = viewer.constructor;
  if (P3.slice !== 'none') {
    const img = sim3d.sliceImage(P3.slice, P3.slicePos, P3.sliceField, cmapRGB);
    viewer.setLayer('slice', img ? V.slicePlane(img.canvas, P3.slice, P3.slicePos, img.box) : null);
  } else viewer.setLayer('slice', null);
  if (P3.streams) viewer.setLayer('streams', V.streamlineObject(sim3d.streamlines(S.model), s => viridis(Math.min(1, s / 1.6)).map(c => (c / 255) ** 2.2)));
  else viewer.setLayer('streams', null);
}

function sim3dSpecs() {
  const d = S.model ? S.model.dims : { width: 1, height: 1, length: 1, zMax: 1 };
  const range = P3.slice === 'xz' ? [P3.sym ? 0 : -d.width, d.width] : P3.slice === 'xy' ? [0, d.zMax * 1.5] : [-0.5 * d.length, 2 * d.length];
  return [
    { key: 'grid', label: 'Malla 3D', type: 'select', string: true, options: Object.entries(GRID3).map(([k, g]) => [k, g.label]),
      tip: 'Cuántas celdas caben a lo largo del modelo. Más celdas = más detalle (sobre todo en los bajos y las aristas), pero más memoria y más lento.' },
    { key: 'sym', label: 'Media maqueta (plano de simetría)', type: 'check',
      tip: 'Simula solo medio modelo con un espejo en el centro: el doble de resolución con la misma memoria. Úsalo si el modelo es simétrico (casi todos los coches lo son).' },
    { key: 'ReSim', label: 'Re simulado 3D', type: 'log', min: 200, max: 20000, unit: '',
      tip: 'Número de Reynolds de la simulación 3D. Más alto se parece más al real, pero si la malla es gruesa el cálculo puede volverse inestable.' },
    { key: 'surface', label: 'Presión en la superficie', type: 'check',
      tip: 'Colorea el modelo según la presión: azul donde el aire «chupa» (presión baja) y rojo donde empuja (presión alta).' },
    { key: 'slice', label: 'Plano de corte del flujo', type: 'select', string: true, options: [['none', 'Ninguno'], ['xz', 'Longitudinal (lateral)'], ['xy', 'Horizontal (planta)'], ['yz', 'Transversal (de frente)']],
      tip: 'Muestra el flujo en un plano que atraviesa el túnel. El longitudinal por el centro se compara directamente con el perfil 2D.' },
    { key: 'slicePos', label: 'Posición del plano', type: 'range', min: +range[0].toFixed(3), max: +range[1].toFixed(3), step: 0.005, unit: 'm', digits: 3, show: () => P3.slice !== 'none',
      tip: 'Dónde se coloca el plano de corte: distancia al centro, altura sobre el suelo o posición a lo largo, según el plano elegido.' },
    { key: 'sliceField', label: 'Magnitud del plano', type: 'select', string: true, options: [['speed', 'Velocidad'], ['ux', 'Velocidad en el sentido del flujo'], ['cp', 'Presión (Cp)']], show: () => P3.slice !== 'none',
      tip: 'Qué se colorea en el plano: la velocidad del aire, solo su componente hacia atrás (azul oscuro = aire que vuelve hacia delante) o la presión.' },
    { key: 'streams', label: 'Líneas de corriente', type: 'check',
      tip: 'Trayectorias del aire desde delante del modelo, coloreadas por velocidad: se ve cómo lo rodea y cómo se enrolla detrás.' },
  ];
}

function modelSpecs(p) {
  const M = S.model, d = M ? M.dims : { width: 1, zMin: 0, zMax: 1 };
  const xz = p.plane === 'xz';
  return [
    { key: 'units', label: 'Unidades del archivo', type: 'select', string: true, options: [['mm', 'milímetros'], ['cm', 'centímetros'], ['m', 'metros'], ['in', 'pulgadas']],
      tip: 'En qué unidades se exportó el modelo. CATIA suele exportar en milímetros; si las medidas del cuadro de abajo no cuadran con la pieza real, cámbialas aquí.' },
    { key: 'nose', label: 'Dirección del morro', type: 'select', string: true, options: AXES.map(a => [a, `${a} del archivo`]),
      tip: 'Hacia qué eje del archivo apunta la parte delantera, que es la que recibe el aire. En CATIA de automoción el eje X suele ir hacia atrás, así que el morro está en −X.' },
    { key: 'up', label: 'Eje vertical', type: 'select', string: true, options: AXES.map(a => [a, `${a} del archivo`]),
      tip: 'Qué eje del archivo apunta hacia arriba (casi siempre +Z). Si el modelo sale tumbado en la vista 3D, cámbialo.' },
    { key: 'ride', label: 'Altura sobre el suelo', type: 'range', min: 0, max: 400, step: 1, unit: 'mm',
      tip: 'Distancia entre el punto más bajo del modelo y el suelo. Con 0 lo toca (por ejemplo, las ruedas). Más altura = menos efecto suelo.' },
    { key: 'plane', label: 'Plano del corte 2D', type: 'select', string: true, options: [['xz', 'Longitudinal (vista lateral)'], ['xy', 'Horizontal (vista en planta)']],
      tip: 'Cómo se corta el modelo para el CFD 2D. Longitudinal: como mirar el coche de lado, con el suelo debajo. Horizontal: visto desde arriba, sin suelo.' },
    { key: 'pos', label: xz ? 'Posición del corte (desde el centro)' : 'Altura del corte', type: 'range', min: xz ? -d.width / 2 : d.zMin, max: xz ? d.width / 2 : d.zMax, step: 0.001, unit: 'm', digits: 3,
      tip: xz ? 'A qué distancia del plano central del modelo se corta. 0 = por el centro; hacia los lados pasarás por otras zonas (pontones, ruedas, bordes del fondo).' : 'A qué altura sobre el suelo se corta el modelo.' },
    { key: 'ground', label: 'Suelo', type: 'select', string: true, options: [['moving', 'Suelo móvil (como en pista)'], ['fixed', 'Suelo fijo (túnel sin cinta)'], ['none', 'Sin suelo (flujo libre)']], show: q => q.plane === 'xz',
      tip: 'Suelo móvil: como un coche en pista. Suelo fijo: túnel sin cinta, con una capa de aire lento pegada al suelo. Sin suelo: el objeto en el aire libre.' },
    { key: 'axleF', label: 'Eje delantero', type: 'range', min: 0, max: 60, step: 1, unit: '% de L', show: q => q.plane === 'xz' && q.ground !== 'none',
      tip: 'Dónde está el eje delantero, en % de la longitud desde el morro. Solo sirve para repartir la carga entre delante y detrás.' },
    { key: 'axleR', label: 'Eje trasero', type: 'range', min: 40, max: 100, step: 1, unit: '% de L', show: q => q.plane === 'xz' && q.ground !== 'none',
      tip: 'Dónde está el eje trasero, en % de la longitud desde el morro.' },
  ];
}

function renderModelPanel(root) {
  const fileIn = el('input', { type: 'file', accept: '.stl,.obj,.STL,.OBJ', id: 'modelFile', class: 'visually-hidden' });
  fileIn.addEventListener('change', () => { importFile(fileIn.files[0]); fileIn.value = ''; });
  root.append(el('div', { class: 'row gap wrap' },
    el('label', { class: 'btn primary', for: 'modelFile' }, 'Importar STL / OBJ'), fileIn,
    el('button', { class: 'btn sm', onclick: () => loadExample() }, 'Ejemplo: cuerpo de Ahmed'),
    el('button', { class: 'btn sm', onclick: () => setView3D(!S.view3d) }, S.view3d ? 'Ver perfil 2D' : 'Ver en 3D')),
  el('p', { class: 'muted small' }, 'Desde CATIA: Archivo → Guardar como → tipo «stl». También puedes arrastrar el archivo a la vista. Los .CATPart y .stp no se pueden leer en el navegador.'));
  const M = S.model;
  if (M) {
    const st = M.stats, d = M.dims;
    root.append(el('div', { class: 'info', html:
      `<b>${M.name}</b> · ${st.nTri.toLocaleString('es-ES')} triángulos (${M.mesh.format})<br>` +
      `Medidas: <b>${d.length.toFixed(3)} × ${d.width.toFixed(3)} × ${d.height.toFixed(3)} m</b> (largo × ancho × alto)<br>` +
      `Área frontal: <b>${M.frontalArea().toFixed(4)} m²</b><br>` +
      (st.watertight ? 'Malla cerrada ✓' : `⚠ Malla con ${st.open} bordes abiertos${st.nonManifold ? ` y ${st.nonManifold} aristas compartidas por más de dos caras` : ''}: los cortes pueden quedar abiertos.`) }));
  }
  if (S.view3d) render3DPanel(root);
  const pbox = el('div');
  root.append(el('h3', {}, S.view3d ? 'Modelo y corte 2D' : 'Modelo y corte'), pbox);
  new ParamPanel(pbox, modelSpecs(S.params), S.params, k => {
    const geom = MODEL_GEOM.includes(k);
    if (k === 'plane') S.params.pos = S.params.plane === 'xy' && S.model ? +(S.model.dims.zMin + 0.5 * S.model.dims.height).toFixed(3) : 0;
    rebuild({ resetFlow: geom && k !== 'ride' || k === 'plane' || k === 'ground' });
    if (geom || k === 'plane' || k === 'ground') { renderCasePanel(); renderFlowPanel(); }
    noteChange(k);
    // la geometría o el suelo cambian el caso 3D: se recalcula
    if (S.view3d && sim3d.state !== 'idle' && (geom || ['ground', 'axleF', 'axleR'].includes(k))) start3D([k]);
    updateWhy(true);
  });
}

function render3DPanel(root) {
  const running = sim3d.state === 'running', active = sim3d.state === 'running' || sim3d.state === 'paused';
  root.append(el('h3', {}, 'Simulación 3D'),
    el('p', { class: 'muted small' }, 'CFD 3D con Lattice Boltzmann en la GPU (WebGPU). Usa la velocidad, el Re y el suelo de este caso; el modelo se convierte en celdas sólidas.'),
    el('div', { class: 'row gap wrap' },
      el('button', { class: 'btn primary', onclick: () => start3D() }, active ? 'Reiniciar 3D' : 'Simular en 3D'),
      active ? el('button', { class: 'btn', onclick: () => { sim3d.pause(running); renderCasePanel(); update3DHUD(); } }, running ? 'Pausa 3D' : 'Continuar 3D') : null));
  const box = el('div');
  root.append(box);
  new ParamPanel(box, sim3dSpecs(), P3, k => {
    if (k === 'grid' || k === 'sym' || k === 'ReSim') { if (sim3d.state !== 'idle') start3D([k === 'grid' ? 'grid3' : k === 'sym' ? 'sym' : 'ReSim']); else renderCasePanel(); return; }
    if (k === 'slice') { const d = S.model.dims; P3.slicePos = P3.slice === 'xz' ? (P3.sym ? 0.02 : 0) : P3.slice === 'xy' ? +(d.zMin + 0.3 * d.height).toFixed(3) : +(d.length * 1.05).toFixed(3); renderCasePanel(); }
    update3DLayers();
  });
  if (sim3d.dev) root.append(el('p', { class: 'muted small' }, `GPU: ${sim3d.dev.name || 'WebGPU'} · hasta ${(sim3d.dev.maxBuffer / 2 ** 20).toFixed(0)} MB por buffer.`));
}

function togglePlay() {
  S.running = !S.running;
  $('#playBtn').textContent = S.running ? 'Pausa' : 'Continuar';
}

function setKind(k) {
  if (sweep) { sweep.stop(); sweep = null; }
  if (S.view3d && k !== 'model') setView3D(false);
  S.kind = k;
  analysis.clear();
  $('#viewSeg').hidden = k !== 'model';
  $$('#caseSeg button').forEach(b => b.classList.toggle('active', b.dataset.case === k));
  if (k === 'cylinder' && S.viz.field === 0) S.viz.field = 4;
  if (k !== 'cylinder' && S.viz.field === 4 && !S.vizUserSet) S.viz.field = 0;
  view.reset();
  rebuild({ resetFlow: true });
  renderCasePanel(); renderFlowPanel(); renderVizPanel();
  updateWhy(true);
}

function renderCasePanel() {
  const root = $('#tab-case');
  root.innerHTML = '';
  const intro = {
    airfoil: 'Perfil NACA de 4 dígitos en flujo libre o cerca del suelo. Prueba a subir α hasta ver la separación, o a invertirlo y acercarlo al suelo.',
    multi: 'Alerón de dos elementos (principal + flap), como los de un monoplaza. El gap entre ambos es la clave.',
    car: 'Sección longitudinal de un monoplaza de efecto suelo de 5 m cortada por el túnel Venturi del fondo (a ~35 cm del eje, donde se genera la carga): alerón delantero, entrada del túnel, garganta, difusor, pontón y alerón trasero. Suelo móvil como en pista.',
    cylinder: 'Caso clásico de validación: calle de vórtices de Kármán. Con giro aparece el efecto Magnus.',
    draw: 'Dibuja obstáculos con el ratón sobre la vista: clic izquierdo pinta, clic derecho (o Mayús) borra.',
    model: 'Importa un modelo 3D (por ejemplo, exportado de CATIA) y analízalo: córtalo por un plano para el CFD 2D, o míralo y simúlalo en 3D con el botón «3D» de la barra superior.',
  }[S.kind];
  root.append(el('h3', {}, CASES[S.kind].name), el('p', { class: 'muted small' }, intro));
  if (S.kind === 'model') renderModelPanel(root);
  else {
    const pbox = el('div');
    root.append(pbox);
    new ParamPanel(pbox, CASE_SPECS[S.kind], S.params, (k, v) => {
      if (k === 'brush') return;
      rebuild({ resetFlow: k === 'ground' });
      if (k === 'ground') renderCasePanel();
      refreshCaseInfo();
      noteChange(k);
      updateWhy(true);
    });
  }
  if (S.kind === 'draw') root.append(el('div', { class: 'row gap' },
    el('button', { class: 'btn sm', onclick: () => { S.drawMask = null; rebuild({ resetFlow: true }); } }, 'Borrar todo'),
    el('button', { class: 'btn sm', onclick: () => presetDraw('plate') }, 'Placa plana'),
    el('button', { class: 'btn sm', onclick: () => presetDraw('square') }, 'Cuadrado'),
    el('button', { class: 'btn sm', onclick: () => presetDraw('tandem') }, 'Dos cilindros')));
  S.caseInfoBox = el('div', { class: 'info' });
  root.append(S.caseInfoBox);
  refreshCaseInfo();
  // barrido
  const sw = SWEEPABLE[S.kind].filter(s => !s.needsGround || (S.params.ground && S.params.ground !== 'none'));
  if (sw.length) {
    root.append(el('h3', {}, 'Barrido paramétrico'));
    const st = S.sweepCfg && S.sweepCfg.kind === S.kind && sw.find(s => s.key === S.sweepCfg.key) ? S.sweepCfg : { kind: S.kind, ...sw[0] };
    S.sweepCfg = st;
    const specs = [
      { key: 'key', label: 'Parámetro', type: 'select', string: true, options: sw.map(s => [s.key, s.label]), tip: 'Qué parámetro se va cambiando automáticamente para ver cómo evolucionan las fuerzas (por ejemplo, la curva de sustentación frente al ángulo).' },
      { key: 'from', label: 'Desde', type: 'range', min: -20, max: 200, step: 0.01, digits: 3, tip: 'Primer valor del barrido.' },
      { key: 'to', label: 'Hasta', type: 'range', min: -20, max: 200, step: 0.01, digits: 3, tip: 'Último valor del barrido.' },
      { key: 'n', label: 'Puntos', type: 'range', min: 2, max: 16, step: 1, tip: 'Cuántos valores se prueban entre el primero y el último. Más puntos = curva más detallada, pero tarda más.' },
    ];
    const box = el('div');
    for (const s of specs) box.append(control(s, st[s.key], (k, v) => {
      st[k] = v;
      if (k === 'key') { Object.assign(st, sw.find(q => q.key === v)); renderCasePanel(); }
    }));
    S.sweepBtn = el('button', { class: 'btn primary', onclick: () => (sweep && sweep.running ? stopSweep() : startSweep()) }, sweep && sweep.running ? 'Detener barrido' : 'Lanzar barrido');
    S.sweepProg = el('div', { class: 'progress' }, el('i'));
    S.sweepTxt = el('div', { class: 'muted small' });
    root.append(box, S.sweepBtn, S.sweepProg, S.sweepTxt,
      el('p', { class: 'muted small' }, 'Cada punto espera a que el flujo se adapte al cambio y luego promedia. El flujo no se reinicia entre puntos, así que el barrido es casi-estacionario (con histéresis posible cerca de la pérdida, como en un túnel real).'));
    updateSweepUI();
  }
}

function refreshCaseInfo() {
  const b = S.caseInfoBox;
  if (!b || !caseData) return;
  const i = caseData.info, items = [];
  items.push(`Longitud de referencia: <b>${caseData.Lref} celdas</b> (${fmtLen(lp.dx)} por celda).`);
  if (S.kind === 'multi' && i.gapCells != null) items.push(`Gap real ${(i.gapReal * 100).toFixed(1)} % c = <b>${i.gapCells.toFixed(1)} celdas</b>${i.gapCells < 2.5 ? ' ⚠ poco resuelto' : ''}. Cuerda total ${i.cref.toFixed(2)} c.`);
  if (i.hCells != null) items.push(`Altura al suelo: ${i.hCells.toFixed(1)} celdas${i.hCells < 4 ? ' ⚠ muy pocas celdas en el hueco' : ''}.`);
  if (S.kind === 'car') items.push(`Garganta del túnel: <b>${i.throatMm.toFixed(0)} mm = ${i.throatCells.toFixed(1)} celdas</b>${i.throatCells < 7 ? ' ⚠ poco resuelta: sube la resolución' : ''}. Fondo a ${S.params.rideF}/${S.params.rideR} mm (del./tras.).`);
  if (S.kind === 'cylinder') items.push(`D = ${i.D} celdas.`);
  if (S.kind === 'draw') items.push(caseData.drawn ? `Altura frontal dibujada: ${caseData.Lref} celdas.` : 'Aún no hay nada dibujado.');
  if (S.kind === 'model') {
    if (i.noModel) items.push('Aún no hay modelo: importa un STL/OBJ o carga el ejemplo.');
    else {
      items.push(`El corte tiene <b>${i.loops} contorno${i.loops === 1 ? '' : 's'}</b>${i.open ? ` (⚠ ${i.open} sin cerrar: malla con agujeros)` : ''}${i.loops === 0 ? ' — <b>el plano no corta el modelo</b>: cambia la posición del corte' : ''}.`);
      if (i.clearCells != null && i.loops) items.push(`Hueco bajo el modelo en este corte: <b>${(i.clearCells * lp.dx * 1000).toFixed(0)} mm = ${i.clearCells.toFixed(1)} celdas</b>${i.clearCells < 4 ? ' ⚠ pocas celdas: sube la resolución' : ''}.`);
    }
  }
  b.innerHTML = items.join('<br>');
}

function startSweep() {
  const cfg = S.sweepCfg;
  const values = linspace(cfg.from, cfg.to, cfg.n);
  const orig = { ...S.params };
  const apply = v => {
    if (cfg.key === 'ride' && S.kind === 'car') { S.params.rideF = Math.round(v); S.params.rideR = Math.round(v + (orig.rideR - orig.rideF)); }
    else S.params[cfg.key] = v;
    rebuild();
  };
  sweep = new Sweep({
    key: cfg.key, values, apply, spec: { key: cfg.key, label: cfg.label },
    settleSteps: lp.stepsFor(SWEEP_SETTLE[S.kind]), avgSteps: lp.stepsFor(SWEEP_AVG[S.kind]),
    onDone: () => { Object.assign(S.params, orig); rebuild(); renderCasePanel(); toast('Barrido terminado: resultados en la gráfica «Barrido».'); drawSweepChart(); updateWhy(true); },
  });
  S.sweepBtn.textContent = 'Detener barrido';
  drawSweepChart();
}

function stopSweep() {
  if (!sweep) return;
  sweep.stop();
  S.sweepBtn.textContent = 'Lanzar barrido';
  updateSweepUI();
}

function updateSweepUI() {
  if (!S.sweepProg || !sweep) { if (S.sweepTxt) S.sweepTxt.textContent = ''; return; }
  const p = sweep.progress(gpu.steps);
  S.sweepProg.firstChild.style.width = (100 * p).toFixed(1) + '%';
  const steps = (sweep.settleSteps + sweep.avgSteps) * (sweep.values.length - Math.max(0, sweep.i));
  const eta = stepRate > 0 ? steps / stepRate : NaN;
  S.sweepTxt.textContent = sweep.done ? `Terminado: ${sweep.results.length} puntos.` : sweep.running
    ? `Punto ${Math.max(1, sweep.i + 1)}/${sweep.values.length} (${sweep.values[Math.max(0, sweep.i)]}) · quedan ~${Number.isFinite(eta) ? Math.ceil(eta) : '—'} s` : `Detenido con ${sweep.results.length} puntos.`;
  drawSweepChart();
}

function renderFlowPanel() {
  const root = $('#tab-flow');
  root.innerHTML = '';
  const vals = { ...S.flow };
  root.append(el('h3', {}, 'Condiciones del flujo'));
  const box = el('div');
  root.append(box);
  new ParamPanel(box, FLOW_SPECS, vals, (k, v) => {
    if (k === 'L' || k === 'ReSim') S.flowByKind[S.kind][k] = v; else S.shared[k] = v;
    if (k === 'res') { newSolver(); rebuild({ resetFlow: true }); }
    else if (k === 'Ulat') { updateLattice(); monitor.markChange(gpu.steps); }
    else { updateLattice(); if (k === 'ReSim' || k === 'les' || k === 'cs') monitor.markChange(gpu.steps); }
    refreshFlowInfo();
    refreshCaseInfo();
    noteChange(k);
  });
  S.flowInfo = el('div', { class: 'info' });
  root.append(S.flowInfo);
  refreshFlowInfo();
}

function refreshFlowInfo() {
  if (!S.flowInfo) return;
  const warn = lp.tau0 < 0.505 ? '<br><b>⚠ τ muy cerca de 0.5</b>: el esquema puede volverse inestable; activa la LES o sube la resolución.' : '';
  S.flowInfo.innerHTML = `<div class="kv">
    <span>Re físico (U∞·L/ν del aire)</span><span>${fmtRe(lp.RePhys)}</span>
    <span>Re simulado</span><span>${fmtRe(lp.ReSim)}</span>
    <span>τ molecular</span><span>${lp.tau0.toFixed(4)}</span>
    <span>LES (Cs)</span><span>${lp.cs ? lp.cs.toFixed(2) : 'no'}</span>
    <span>Mach de red / real</span><span>${lp.Ma.toFixed(3)} / ${lp.MaPhys.toFixed(3)}</span>
    <span>Δx · Δt</span><span>${fmtLen(lp.dx)} · ${fmtTime(lp.dt)}</span>
    <span>Presión dinámica q</span><span>${lp.q.toFixed(0)} Pa</span></div>
    <p>El Re simulado es ${lp.ReSim < lp.RePhys ? `${fmtRe(lp.RePhys / lp.ReSim)} veces menor` : 'igual o mayor'} que el real: los coeficientes son los del Re simulado. Los campos se muestran en unidades SI escalando por U∞ y q.</p>${warn}`;
}

function renderVizPanel() {
  const root = $('#tab-viz');
  root.innerHTML = '';
  root.append(el('h3', {}, 'Campo'));
  const specs = [
    { key: 'field', label: 'Magnitud', type: 'select', options: FIELDS.map(f => [f.id, f.label]),
      tip: 'Qué se colorea en la vista: la velocidad del aire, una de sus componentes, la presión, el giro del aire (vorticidad) o el humo.' },
    { key: 'mean', label: 'Media temporal (en vez de instantáneo)', type: 'check', hint: 'Promedio exponencial de ~2 L/U: muestra la burbuja de recirculación media',
      tip: 'Promedia el flujo en el tiempo: en vez de cada remolino ves la forma media de la estela y de las zonas de aire revuelto.' },
    { key: 'contrast', label: 'Contraste', type: 'range', min: 0.25, max: 4, step: 0.05, digits: 2,
      tip: 'Estira la escala de colores para distinguir diferencias pequeñas (o la comprime si todo se satura).' },
  ];
  const specs2 = [
    { key: 'particles', label: 'Partículas trazadoras (16 384)', type: 'check', tip: 'Puntos que viajan con el aire: enseñan por dónde va y a qué velocidad.' },
    { key: 'smoke', label: 'Humo superpuesto', type: 'check', tip: 'Hilos de humo que salen por la izquierda, como en un túnel de viento real: se ve dónde se despega el aire.' },
    { key: 'streams', label: 'Líneas de corriente', type: 'check', hint: 'Del campo instantáneo o medio, según la opción de arriba', tip: 'Líneas que siguen la dirección del aire en cada punto. Donde se juntan, el aire va más rápido.' },
    { key: 'cpArrows', label: 'Flechas de Cp en la superficie (azul succión, naranja presión)', type: 'check', tip: 'Flechas sobre la superficie: azules donde el aire «chupa» (presión baja) y naranjas donde empuja (presión alta).' },
    { key: 'forceArrow', label: 'Flechas de sustentación y resistencia', type: 'check', tip: 'Dibuja la fuerza vertical (verde) y la resistencia (naranja) que hace el aire sobre el objeto.' },
    { key: 'sepMarks', label: 'Marcar puntos de separación', type: 'check', tip: 'Marca dónde el aire deja de seguir la superficie y se despega.' },
  ];
  const on = (k, v) => { S.viz[k] = v; if (k === 'field') S.vizUserSet = true; if (k === 'smoke' && v) gpu.clearDye(); if (k === 'streams') streamCache = null; updateLegend(); };
  for (const s of specs) root.append(control(s, S.viz[s.key], on));
  root.append(el('h3', {}, 'Capas'));
  for (const s of specs2) root.append(control(s, S.viz[s.key], on));
  root.append(el('div', { class: 'row gap' }, el('button', { class: 'btn sm', onclick: () => view.reset() }, 'Encuadre completo'),
    el('button', { class: 'btn sm', onclick: () => zoomToBody() }, 'Zoom al cuerpo')));
  root.append(el('p', { class: 'muted small' }, 'Pasa el ratón por la vista para leer velocidad, presión y vorticidad en ese punto. Con mucho zoom verás el escalonado de la malla: es la geometría que realmente ve el solver.'));
}

function zoomToBody() {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const b of caseData.bodies) for (const q of b.pts) { x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
  if (!Number.isFinite(x0)) return;
  view.cx = (x0 + x1) / 2; view.cy = (y0 + y1) / 2;
  const fit = Math.max(gpu.nx / view.w, gpu.ny / view.h);
  view.zoom = Math.max(1, Math.min(40, fit / (Math.max((x1 - x0) * 1.4 / view.w, (y1 - y0) * 2.2 / view.h))));
  view.clamp();
}

function presetDraw(kind) {
  const m = buildCase('draw', gpu.nx, gpu.ny, {}).mask;
  const { nx, ny } = gpu;
  const cy = ny / 2, x = nx * 0.25, h = ny / 8;
  if (kind === 'plate') { for (let j = Math.round(cy - h / 2); j < cy + h / 2; j++) for (let i = Math.round(x); i < x + 3; i++) m[4 * (j * nx + i)] = CELL.BODY; }
  if (kind === 'square') { for (let j = Math.round(cy - h / 2); j < cy + h / 2; j++) for (let i = Math.round(x); i < x + h; i++) m[4 * (j * nx + i)] = CELL.BODY; }
  if (kind === 'tandem') { fillDisc(m, nx, ny, x, cy + 0.3, h / 2, CELL.BODY); fillDisc(m, nx, ny, x + 3 * h, cy + 0.3, h / 2, CELL.BODY); }
  S.drawMask = m;
  rebuild({ resetFlow: true });
  noteChange('shape');
}

function updateDrawRef() {
  const e = drawnExtent(caseData.mask, gpu.nx, gpu.ny);
  caseData.drawn = !!e;
  if (e) { caseData.Lref = e.h; caseData.ref = [e.cx, e.cy]; caseData.info.h = e.h; }
}

// ---------------------------------------------------------------- ratón y teclado
function bindViewEvents() {
  const cv = $('#gl');
  cv.addEventListener('contextmenu', e => e.preventDefault());
  cv.addEventListener('wheel', e => { e.preventDefault(); const r = cv.getBoundingClientRect(); view.zoomAt(e.clientX - r.left, e.clientY - r.top, e.deltaY < 0 ? 1.15 : 1 / 1.15); }, { passive: false });
  cv.addEventListener('dblclick', () => view.reset());
  cv.addEventListener('pointerdown', e => {
    const r = cv.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    cv.setPointerCapture(e.pointerId);
    if (S.kind === 'draw' && (e.button === 0 || e.button === 2)) {
      painting = { erase: e.button === 2 || e.shiftKey, last: view.toDomain(px, py) };
      paintAt(painting.last, painting.erase);
    } else dragging = { x: px, y: py };
  });
  cv.addEventListener('pointermove', e => {
    const r = cv.getBoundingClientRect();
    const px = e.clientX - r.left, py = e.clientY - r.top;
    const d = view.toDomain(px, py);
    hoverPos = d; hoverPos.screen = [px, py]; hoverPos.erase = e.shiftKey || (painting && painting.erase);
    if (painting) {
      const [x0, y0] = painting.last, n = Math.ceil(Math.hypot(d[0] - x0, d[1] - y0) / Math.max(1, S.params.brush / 2));
      for (let k = 1; k <= n; k++) paintAt([x0 + (d[0] - x0) * k / n, y0 + (d[1] - y0) * k / n], painting.erase);
      painting.last = d;
    } else if (dragging) { view.pan(px - dragging.x, py - dragging.y); dragging = { x: px, y: py }; }
  });
  const end = () => {
    if (painting) { painting = null; updateDrawRef(); updateLattice(); monitor.markChange(gpu.steps); refreshCaseInfo(); noteChange('shape'); }
    dragging = null;
  };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('pointerleave', () => { hoverPos = null; });
}

function paintAt([x, y], erase) {
  const r = S.params.brush;
  fillDisc(caseData.mask, gpu.nx, gpu.ny, x, y, r, erase ? CELL.FLUID : CELL.BODY);
  // no borrar la entrada/salida ni los bordes del dominio
  gpu.updateMaskRect(Math.floor(x - r - 1), Math.floor(y - r - 1), Math.ceil(2 * r + 3), Math.ceil(2 * r + 3));
}

function onKey(e) {
  if (e.target.closest('input, select, textarea')) return;
  if (e.key === ' ') { e.preventDefault(); togglePlay(); }
  else if (e.key === 'r' || e.key === 'R') rebuild({ resetFlow: true });
  else if (e.key === 'h' || e.key === 'H') $('#help').open ? $('#help').close() : $('#help').showModal();
  else if (/^[1-6]$/.test(e.key)) { S.viz.field = +e.key - 1; S.vizUserSet = true; renderVizPanel(); updateLegend(); }
}

let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 6000);
}

// API de depuración / pruebas E2E
window.app = {
  get state() { return S; }, get gpu() { return gpu; }, get caseData() { return caseData; }, get lp() { return lp; }, get monitor() { return monitor; },
  get sweep() { return sweep; }, get ref() { return ref; }, get stepsPerFrame() { return stepsPerFrame; }, get stepRate() { return stepRate; },
  stats: () => computeStats(), surf: () => lastSurf, setKind, rebuild, showTab, startSweep, stopSweep, view: () => view, panels: () => panels,
  /** Avanza n fotogramas a mano (pruebas con la pestaña sin pintar). dtFrame: segundos simulados por fotograma. */
  tick: (n = 1, dtFrame = 1 / 30) => { for (let i = 0; i < n; i++) tick(lastT + dtFrame * 1000); },
  analysis, importFile, loadExample, setView3D, get viewer() { return viewer; }, get model() { return S.model; }, noteChange,
  sim3d, analysis3d, P3, start3D, update3DLayers, update3DHUD,
  setSweep: cfg => { Object.assign(S.sweepCfg, cfg); }, whyText: () => { updateWhy(true); return $('#whyBody').innerText; },
  setParam: (k, v) => { S.params[k] = v; rebuild(); renderCasePanel(); }, setFlow: setFlowKey, labs: () => panels.labs,
};

boot();
