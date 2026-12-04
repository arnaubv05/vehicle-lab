// Editor de trazada: puntos de control sobre la trazada que solo se mueven en lateral, con radio de
// influencia, silueta semitransparente del coche (dimensiones reales) y contorno de límites de pista.
// La forma de la trazada la calcula lineEdit.js; la regla de límites es la de la simulación (footprint.js).

import { buildEditedLine, HANDLE_R, MIN_HANDLE_GAP, maxOffset, baseOffsetAt } from '../ai/lineEdit.js';
import { planProfile } from '../ai/driverPlan.js';
import { footprint, checkFootprint, lineFootprint } from '../physics/footprint.js';
import { el, fmtLap, fmtDelta } from './dom.js';
import { infoIcon } from './tooltip.js';

const SURF_TXT = ['asfalto', 'piano', 'fuera'];
const STATUS_TXT = ['las 4 ruedas sobre asfalto', 'alguna rueda sobre el piano', 'alguna rueda fuera de pista', 'las 4 ruedas fuera: vuelta inválida'];
const STATUS_COL = ['#34d399', '#f4d35e', '#ff9a3c', '#ff6b6b'];
const fmtM = (x, d = 2) => (x >= 0 ? '+' : '−') + Math.abs(x).toFixed(d) + ' m';

export class LineEditor {
  /**
   * @param o.root        pestaña «Trazada»
   * @param o.viewWrap    contenedor de la vista 3D (para la lectura junto al cursor)
   * @param o.track, o.baseLine, o.renderer, o.freeCam, o.carParams
   * @param o.getLine()        trazada que conduce la simulación
   * @param o.getHandles()     puntos de control del plan actual
   * @param o.getAutopilot()   piloto (tablas del setup para el tiempo estimado)
   * @param o.getPlan()        plan completo (para exportar)
   * @param o.onChange(handles)  aplicar los puntos de control al plan
   * @param o.onImport(plan)   cargar un plan completo
   * @param o.onEnter(), o.onExit(), o.onTest()
   */
  constructor(o) {
    Object.assign(this, o);
    this.fp = footprint(this.carParams);
    this.handles = (this.getHandles() || []).map(h => ({ ...h }));
    this.lastCommitted = JSON.stringify(this.handles);
    this.sel = -1;
    this.active = false;
    this.undoStack = [];
    this.preview = null;
    this.defaultR = HANDLE_R.def;
    this.lim = maxOffset(this.track);
    this.readout = el('div', { class: 'edit-readout mono', 'aria-live': 'polite' });
    this.banner = el('div', { class: 'edit-banner' },
      el('b', {}, 'Editor de trazada'),
      el('span', {}, 'Clic en la trazada: añadir punto · Arrastrar punto: mover en lateral (Mayús = ×0,1) · ←/→: ±5 cm (Mayús ±1 cm) · Supr: borrar · Rueda: zoom · Arrastrar fondo: mover vista'),
      el('button', { class: 'btn sm primary', onclick: () => this.exit() }, 'Salir (Esc)'));
    this.viewWrap.append(this.readout, this.banner);
    this.buildPanel();
    if (this.renderer) {
      const cv = this.renderer.canvas;
      this.freeCam.interceptor = e => this.onPointerDown(e);
      cv.addEventListener('pointermove', e => this.onHover(e));
      cv.addEventListener('pointerleave', () => { if (!this.drag) this.setHover(null); });
      window.addEventListener('pointermove', e => this.onDrag(e));
      window.addEventListener('pointerup', e => this.onUp(e));
    }
    this.refresh();
  }

  line() { return this.preview || this.getLine(); }

  // ------------------------------------------------------------------ panel

  buildPanel() {
    const r = this.root;
    r.innerHTML = '';
    this.editBtn = el('button', { class: 'btn primary', onclick: () => (this.active ? this.exit() : this.enter()) }, 'Editar en la vista 3D');
    this.summary = el('div', { class: 'setup-summary pilot-summary' });
    this.nInput = el('input', { type: 'number', step: 0.01, class: 'num mono', 'aria-label': 'Distancia del punto al eje de la pista en metros' });
    this.nInput.addEventListener('change', () => { if (this.sel >= 0) this.setN(this.sel, +this.nInput.value, true); });
    this.rInput = el('input', { type: 'range', min: HANDLE_R.min, max: HANDLE_R.max, step: 1, 'aria-label': 'Radio de influencia en metros' });
    this.rVal = el('span', { class: 'val mono' });
    this.rInput.addEventListener('input', () => { this.rVal.textContent = this.rInput.value + ' m'; if (this.sel >= 0) { this.handles[this.sel].R = +this.rInput.value; this.updatePreview(); } });
    this.rInput.addEventListener('change', () => { if (this.sel >= 0) { this.pushUndo(this.lastCommitted); this.commit(); } this.defaultR = +this.rInput.value; });
    this.selTitle = el('div', { class: 'edit-sel-title' });
    this.selInfo = el('div', { class: 'kv-list small' });
    this.selBox = el('div', { class: 'edit-sel' },
      this.selTitle,
      el('div', { class: 'edit-row' }, el('span', { class: 'lbl-info' }, 'Distancia al eje', infoIcon('Dónde pasa el centro del coche respecto al eje de la pista. Positivo = a la izquierda en el sentido de marcha; negativo = a la derecha. La pista mide 12 m (±6 m).', '', 'Distancia al eje')),
        el('span', { class: 'row gap' }, el('button', { class: 'btn xs', 'aria-label': 'Mover 1 cm a la derecha', onclick: () => this.nudge(-0.01) }, '−'), this.nInput, el('span', { class: 'muted' }, 'm'), el('button', { class: 'btn xs', 'aria-label': 'Mover 1 cm a la izquierda', onclick: () => this.nudge(0.01) }, '+'))),
      el('div', { class: 'edit-row' }, el('span', { class: 'lbl-info' }, 'Radio de influencia', infoIcon('Hasta qué distancia, antes y después del punto, se curva la trazada para llegar a él. Más radio: cambio más suave y largo; menos: más localizado (y más brusco).', `${HANDLE_R.min}–${HANDLE_R.max} m`, 'Radio de influencia')),
        el('span', { class: 'corner-slider' }, this.rInput, this.rVal)),
      this.selInfo,
      el('div', { class: 'row gap wrap' },
        el('button', { class: 'btn sm', onclick: () => this.step(-1) }, '◀ Anterior'),
        el('button', { class: 'btn sm', onclick: () => this.step(1) }, 'Siguiente ▶'),
        el('button', { class: 'btn sm', onclick: () => this.removeSel() }, 'Eliminar punto')));
    this.fileInput = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
    this.fileInput.addEventListener('change', () => this.importFile());
    this.msg = el('div', { class: 'muted small edit-msg' });
    r.append(
      el('p', { class: 'muted small' }, 'Diseña tu propia trazada. Añade puntos de control sobre la línea y desplázalos en lateral: la trazada pasa exactamente por cada punto y se curva de forma suave dentro de su radio de influencia. La silueta del coche te enseña sus dimensiones reales frente a los límites de pista.'),
      el('div', { class: 'row gap wrap' }, this.editBtn, el('button', { class: 'btn', title: 'Salir del editor y hacer una vuelta lanzada con esta trazada', onclick: () => this.onTest() }, 'Probar en pista')),
      this.summary,
      this.selBox,
      el('h3', {}, 'Controles'),
      el('ul', { class: 'edit-help small' },
        el('li', {}, el('b', {}, 'Clic en la trazada'), ': añade un punto (o selecciona el que ya hay cerca).'),
        el('li', {}, el('b', {}, 'Arrastrar un punto'), ': solo se mueve en lateral. Con ', el('kbd', {}, 'Mayús'), ' el movimiento es 10 veces más fino.'),
        el('li', {}, el('kbd', {}, '←'), ' ', el('kbd', {}, '→'), ': ±5 cm hacia la izquierda/derecha de la pista (', el('kbd', {}, 'Mayús'), ' ±1 cm, ', el('kbd', {}, 'Alt'), ' ±25 cm).'),
        el('li', {}, el('kbd', {}, 'Tab'), ' siguiente punto · ', el('kbd', {}, '['), ' ', el('kbd', {}, ']'), ' radio · ', el('kbd', {}, 'Supr'), ' o clic derecho: borrar · ', el('kbd', {}, 'Ctrl+Z'), ': deshacer.'),
        el('li', {}, 'Rueda: zoom hacia el cursor · arrastrar el fondo: mover la vista · doble clic: circuito completo.')),
      el('div', { class: 'edit-legend small' },
        el('span', {}, el('i', { style: { background: STATUS_COL[0] } }), 'asfalto'),
        el('span', {}, el('i', { style: { background: STATUS_COL[1] } }), 'piano'),
        el('span', {}, el('i', { style: { background: STATUS_COL[2] } }), 'alguna rueda fuera'),
        el('span', {}, el('i', { style: { background: STATUS_COL[3] } }), '4 ruedas fuera (inválida)'),
        infoIcon('Misma regla que la simulación: una rueda está en pista si su punto de contacto pisa asfalto o piano; la vuelta se invalida si las cuatro quedan fuera. La silueta usa el rumbo de la trazada (sin el pequeño ángulo de deriva del coche en curva).')),
      el('div', { class: 'row gap wrap' },
        el('button', { class: 'btn sm', onclick: () => this.undo() }, 'Deshacer'),
        el('button', { class: 'btn sm', onclick: () => this.resetLine() }, 'Restablecer trazada óptima'),
        el('button', { class: 'btn sm', onclick: e => this.copyPlan(e.currentTarget) }, 'Copiar plan (JSON)'),
        // dentro de un marco (Artifact de claude.ai) el visor bloquea las descargas: ahí solo se ofrece copiar
        window.self === window.top ? el('button', { class: 'btn sm', onclick: () => this.savePlan() }, 'Guardar archivo') : null,
        el('button', { class: 'btn sm', onclick: () => this.fileInput.click() }, 'Cargar archivo'),
        this.fileInput),
      this.msg);
  }

  // ------------------------------------------------------------------ estado

  /** Sincroniza con el plan aplicado (tras cambios externos: importar, restablecer…). */
  syncFromPlan() {
    const keepS = this.sel >= 0 && this.handles[this.sel] ? this.handles[this.sel].s : null;
    this.handles = (this.getHandles() || []).map(h => ({ ...h }));
    this.sel = keepS == null ? -1 : this.handles.findIndex(h => Math.abs(h.s - keepS) < 0.01);
    this.preview = null;
    this.lastCommitted = JSON.stringify(this.handles);
    this.refresh();
  }

  pushUndo(snapshot) {
    const s = snapshot ?? JSON.stringify(this.handles);
    if (this.undoStack[this.undoStack.length - 1] !== s) this.undoStack.push(s);
    if (this.undoStack.length > 100) this.undoStack.shift();
  }

  undo() {
    const s = this.undoStack.pop();
    if (s == null) { this.flash('Nada que deshacer.'); return; }
    this.handles = JSON.parse(s);
    this.sel = Math.min(this.sel, this.handles.length - 1);
    this.commit(false);
  }

  /** Aplica los puntos de control al plan (recalcula trazada, perfil y estimaciones). */
  commit(withUndo = false) {
    if (withUndo) this.pushUndo(this.lastCommitted);
    this.preview = null;
    const selS = this.sel >= 0 ? this.handles[this.sel].s : null;
    this.onChange(this.handles.map(h => ({ ...h })));
    this.handles = (this.getHandles() || []).map(h => ({ ...h }));
    this.sel = selS == null ? -1 : this.handles.findIndex(h => Math.abs(h.s - selS) < 0.01);
    this.lastCommitted = JSON.stringify(this.handles);
    this.refresh();
  }

  updatePreview() {
    this.preview = buildEditedLine(this.track, this.baseLine, this.handles);
    this.scheduleRefresh();
  }

  scheduleRefresh() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.refresh(true); });
  }

  centreIndex(s) { return Math.round(s / this.track.ds) % this.track.N; }
  lineIndexOf(h) {
    const line = this.line(), sc = line.sCentre;
    let lo = 0, hi = line.N - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (sc[m] <= h.s + 1e-6) lo = m; else hi = m - 1; }
    return lo;
  }

  handleWorld(h) {
    const t = this.track, i = this.centreIndex(h.s);
    return { x: t.x[i] + h.n * t.nx[i], y: t.y[i] + h.n * t.ny[i], cx: t.x[i], cy: t.y[i], nx: t.nx[i], ny: t.ny[i] };
  }

  cornerNear(s) {
    const L = this.track.length;
    let best = null, bd = 160;
    for (const c of this.track.corners) { let d = Math.abs(c.s - s) % L; d = Math.min(d, L - d); if (d < bd) { bd = d; best = c; } }
    return best ? best.name : 'recta';
  }

  setN(k, n, final) {
    const h = this.handles[k];
    if (!h) return;
    if (final) this.pushUndo(this.lastCommitted);
    h.n = Math.max(-this.lim, Math.min(this.lim, Math.round(n * 100) / 100));
    if (final) this.commit(); else this.updatePreview();
  }

  nudge(d) { if (this.sel >= 0) this.setN(this.sel, this.handles[this.sel].n + d, true); }

  step(dir) {
    if (!this.handles.length) return;
    this.sel = this.sel < 0 ? 0 : (this.sel + dir + this.handles.length) % this.handles.length;
    const w = this.handleWorld(this.handles[this.sel]);
    if (this.active) this.freeCam.focus(w.x, w.y, Math.min(this.renderer.free.h, 140));
    this.refresh();
  }

  removeSel() {
    if (this.sel < 0) return;
    this.pushUndo(this.lastCommitted);
    this.handles.splice(this.sel, 1);
    this.sel = -1;
    this.commit();
  }

  resetLine() {
    if (!this.handles.length) return;
    this.pushUndo(this.lastCommitted);
    this.handles = []; this.sel = -1;
    this.commit();
    this.flash('Trazada óptima restablecida (puedes deshacer).');
  }

  flash(t) { this.msg.textContent = t; clearTimeout(this.msgT); this.msgT = setTimeout(() => { if (!this.msg.querySelector('textarea')) this.msg.textContent = ''; }, 4000); }

  // ------------------------------------------------------------------ modo edición

  enter() {
    if (!this.renderer) { this.flash('La vista 3D no está disponible en este navegador.'); return; }
    this.active = true;
    this.prevCam = this.renderer.camMode;
    this.onEnter();
    this.renderer.setEditorVisible(true);
    this.viewWrap.classList.add('editing');
    this.banner.classList.add('show');
    this.editBtn.textContent = 'Salir del editor';
    if (this.sel >= 0) { const w = this.handleWorld(this.handles[this.sel]); this.freeCam.focus(w.x, w.y, 140); }
    else this.freeCam.overview();
    this.lastCommitted = JSON.stringify(this.handles);
    this.refresh();
  }

  exit() {
    if (!this.active) return;
    this.active = false;
    this.drag = null;
    this.renderer.setEditorVisible(false);
    this.viewWrap.classList.remove('editing');
    this.renderer.setGhost(0, null, this.fp); this.renderer.setGhost(1, null, this.fp);
    this.banner.classList.remove('show');
    this.readout.classList.remove('show');
    this.editBtn.textContent = 'Editar en la vista 3D';
    this.renderer.setCamera(this.prevCam && this.prevCam !== 'free' ? this.prevCam : 'chase');
    this.onExit();
  }

  // ------------------------------------------------------------------ ratón

  hitHandle(e) {
    const r = this.renderer.canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = -1, bd = 14 * 14;
    this.handles.forEach((h, k) => {
      const w = this.handleWorld(h), p = this.renderer.worldToScreen(w.x, w.y);
      const d = (p.x - mx) ** 2 + (p.y - my) ** 2;
      if (d < bd) { bd = d; best = k; }
    });
    return best;
  }

  /** Clic en la vista 3D: devuelve true si el editor se queda con él (si no, la cámara arrastra la vista). */
  onPointerDown(e) {
    if (!this.active) return false;
    const k = this.hitHandle(e);
    if (e.button === 2) { if (k >= 0) { this.sel = k; this.removeSel(); return true; } return false; }
    if (e.button !== 0) return false;
    const P = this.renderer.screenToGround(e.clientX, e.clientY);
    if (!P) return false;
    if (k >= 0) { this.sel = k; this.startDrag(e, P); return true; }
    const line = this.line();
    const pr = line.project(P.x, P.y, this.hoverHint ?? -1, {});
    const i = pr.i;
    const dist = Math.hypot(P.x - line.x[i], P.y - line.y[i]);
    if (dist > Math.max(2.5, 12 * this.renderer.metersPerPixel())) return false;
    const s = line.sCentre[i];
    const L = this.track.length;
    const near = this.handles.findIndex(h => { const d = Math.abs(h.s - s) % L; return Math.min(d, L - d) < MIN_HANDLE_GAP; });
    if (near >= 0) { this.sel = near; this.startDrag(e, P); return true; }
    this.pushUndo(this.lastCommitted);
    this.handles.push({ s, n: Math.round(line.offset[i] * 100) / 100, R: this.defaultR });
    this.handles.sort((a, b) => a.s - b.s);
    this.sel = this.handles.findIndex(h => h.s === s);
    this.startDrag(e, P, true);
    return true;
  }

  startDrag(e, P, created = false) {
    const h = this.handles[this.sel], w = this.handleWorld(h);
    this.drag = { id: e.pointerId, n0: h.n, p0: P, nx: w.nx, ny: w.ny, fine: e.shiftKey, moved: false, created, before: this.lastCommitted };
    this.renderer.canvas.setPointerCapture(e.pointerId);
    this.renderer.canvas.style.cursor = 'ew-resize';
    this.refresh(true);
  }

  onDrag(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const P = this.renderer.screenToGround(e.clientX, e.clientY);
    if (!P) return;
    const h = this.handles[this.sel];
    // cambiar de precisión a mitad de arrastre sin saltos: se toma la posición actual como nuevo origen
    if (e.shiftKey !== d.fine) { d.fine = e.shiftKey; d.n0 = h.n; d.p0 = P; }
    const along = (P.x - d.p0.x) * d.nx + (P.y - d.p0.y) * d.ny;
    if (Math.abs(along) > 0.004) d.moved = true;
    h.n = Math.max(-this.lim, Math.min(this.lim, Math.round((d.n0 + along * (d.fine ? 0.1 : 1)) * 100) / 100));
    this.updatePreview();
    this.placeReadout(e, h);
  }

  onUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.renderer.canvas.style.cursor = '';
    if (d.moved || d.created) { this.pushUndo(d.before); this.commit(); }
    else this.refresh();
  }

  onHover(e) {
    if (!this.active || this.drag) return;
    const P = this.renderer.screenToGround(e.clientX, e.clientY);
    if (!P) { this.setHover(null); return; }
    const line = this.line();
    const pr = line.project(P.x, P.y, this.hoverHint ?? -1, {});
    this.hoverHint = pr.i;
    const dist = Math.hypot(P.x - line.x[pr.i], P.y - line.y[pr.i]);
    const k = this.hitHandle(e);
    this.renderer.canvas.style.cursor = k >= 0 ? 'ew-resize' : dist < Math.max(2.5, 12 * this.renderer.metersPerPixel()) ? 'copy' : '';
    if (dist > 25) { this.setHover(null); return; }
    this.setHover(pr.i, e);
  }

  setHover(i, e) {
    if (!this.renderer) return;
    if (i == null) { this.renderer.setGhost(0, null, this.fp); this.readout.classList.remove('show'); return; }
    const line = this.line();
    const chk = checkFootprint(this.track, this.fp, line.x[i], line.y[i], line.heading[i], -1, {});
    this.renderer.setGhost(0, { x: line.x[i], y: line.y[i], psi: line.heading[i], wheels: chk.wheels }, this.fp);
    const st = chk.allOut ? 3 : chk.anyOff ? 2 : chk.anyKerb ? 1 : 0;
    const vRef = this.getAutopilot().vRef;
    this.readout.innerHTML = `<b>${this.cornerNear(line.sCentre[i])}</b> · s ${line.sCentre[i].toFixed(0)} m<br>eje ${fmtM(line.offset[i])} · margen ${fmtM(chk.minMargin)}<br>` +
      `<span style="color:${STATUS_COL[st]}">${STATUS_TXT[st]}</span>` + (this.preview ? '' : ` · ${(vRef[i] * 3.6).toFixed(0)} km/h`);
    this.positionReadout(e);
  }

  placeReadout(e, h) {
    const line = this.line(), i = this.lineIndexOf(h);
    const chk = checkFootprint(this.track, this.fp, line.x[i], line.y[i], line.heading[i], -1, {});
    const st = chk.allOut ? 3 : chk.anyOff ? 2 : chk.anyKerb ? 1 : 0;
    const dOpt = h.n - baseOffsetAt(this.baseLine, h.s, this.track.length);
    this.readout.innerHTML = `<b>eje ${fmtM(h.n)}</b> (${fmtM(dOpt)} vs óptima)${this.drag && this.drag.fine ? ' · precisión ×0,1' : ''}<br>margen ${fmtM(chk.minMargin)} · ` +
      `<span style="color:${STATUS_COL[st]}">${STATUS_TXT[st]}</span>`;
    this.positionReadout(e);
  }

  positionReadout(e) {
    const r = this.viewWrap.getBoundingClientRect();
    const x = Math.min(r.width - 250, e.clientX - r.left + 16), y = Math.min(r.height - 70, e.clientY - r.top + 16);
    this.readout.style.left = Math.max(4, x) + 'px'; this.readout.style.top = Math.max(4, y) + 'px';
    this.readout.classList.add('show');
  }

  // ------------------------------------------------------------------ teclado

  /** Atajos del editor. Devuelve true si consume la tecla. */
  handleKey(e) {
    if (!this.active) return false;
    if (e.target && /input|select|textarea/i.test(e.target.tagName)) return false;
    const k = e.key;
    if (k === 'ArrowLeft' || k === 'ArrowRight') {
      if (this.sel < 0) return true;
      const step = e.shiftKey ? 0.01 : e.altKey ? 0.25 : 0.05;
      const now = performance.now();
      // varias pulsaciones seguidas cuentan como un solo paso para deshacer
      if (!this.keyT || now - this.keyT > 700) this.pushUndo(this.lastCommitted);
      this.keyT = now;
      this.handles[this.sel].n = Math.max(-this.lim, Math.min(this.lim, Math.round((this.handles[this.sel].n + (k === 'ArrowLeft' ? step : -step)) * 100) / 100));
      clearTimeout(this.keyCommitT);
      this.updatePreview();
      this.keyCommitT = setTimeout(() => this.commit(), 250);
      e.preventDefault();
      return true;
    }
    if (k === 'Tab') { e.preventDefault(); this.step(e.shiftKey ? -1 : 1); return true; }
    if (k === '[' || k === ']') {
      if (this.sel >= 0) { this.pushUndo(this.lastCommitted); const h = this.handles[this.sel]; h.R = Math.max(HANDLE_R.min, Math.min(HANDLE_R.max, h.R + (k === ']' ? 5 : -5))); this.defaultR = h.R; this.commit(); }
      return true;
    }
    if (k === 'Delete' || k === 'Backspace') { this.removeSel(); e.preventDefault(); return true; }
    if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') { e.preventDefault(); this.undo(); return true; }
    if (k === 'Escape') { if (this.sel >= 0) { this.sel = -1; this.refresh(); } else this.exit(); return true; }
    // el resto de atajos globales (cámara, pausa…) no actúan mientras se edita
    return ['c', 'p', 'r', 'm', 'l', 't'].includes(k.toLowerCase());
  }

  // ------------------------------------------------------------------ dibujo y resumen

  refresh(fast = false) {
    const line = this.line();
    const ap = this.getAutopilot();
    // tiempo estimado: trazada óptima vs editada (mismo setup y mismos ajustes por curva)
    const ctx = { track: this.track, qss: ap.qss, accTabs: ap.accTabs, push: ap.push };
    if (this.baseTab !== ap.tab || this.baseCorners !== ap.corners) {
      this.baseTab = ap.tab; this.baseCorners = ap.corners;
      this.baseTime = planProfile(this.baseLine, ap.tab, ap.corners, ctx).profile.time;
    }
    const tLine = this.preview ? planProfile(line, ap.tab, ap.corners, ctx).profile.time : ap.planned.profile.time;
    const lf = lineFootprint(this.track, line, this.fp);
    const lim = lf.invalidRuns ? `<b style="color:${STATUS_COL[3]}">⚠ ${lf.invalidRuns} tramo(s) con las 4 ruedas fuera</b>`
      : lf.offRuns ? `<b style="color:${STATUS_COL[2]}">${lf.offRuns} tramo(s) con alguna rueda fuera</b>` : `<b style="color:${STATUS_COL[0]}">✓ dentro</b>`;
    this.summary.innerHTML =
      `<div><span>Puntos de control</span><b class="mono">${this.handles.length}</b></div>` +
      `<div><span>Vuelta est. trazada óptima</span><b class="mono">${fmtLap(this.baseTime)}</b></div>` +
      `<div><span>Vuelta est. tu trazada</span><b class="mono">${fmtLap(tLine)} (${fmtDelta(tLine - this.baseTime, 2)})</b></div>` +
      `<div><span>Límites de pista</span>${lim}</div>`;
    this.renderSel();
    if (!this.renderer) return;
    if (this.preview) this.renderer.setLine(this.preview);
    if (this.active) {
      this.renderer.setEnvelope(line, lf.status, Math.max(this.fp.wheels[0].y, this.fp.wheels[2].y) + 0.2);
      this.renderer.setHandles(this.handles.map((h, k) => ({ ...this.handleWorld(h), sel: k === this.sel })), this.lim);
      if (this.sel >= 0) {
        const i = this.lineIndexOf(this.handles[this.sel]);
        const chk = checkFootprint(this.track, this.fp, line.x[i], line.y[i], line.heading[i], -1, {});
        this.renderer.setGhost(1, { x: line.x[i], y: line.y[i], psi: line.heading[i], wheels: chk.wheels }, this.fp);
      } else this.renderer.setGhost(1, null, this.fp);
    }
  }

  renderSel() {
    const h = this.handles[this.sel];
    this.selBox.classList.toggle('show', !!h);
    if (!h) return;
    const line = this.line(), i = this.lineIndexOf(h);
    const chk = checkFootprint(this.track, this.fp, line.x[i], line.y[i], line.heading[i], -1, {});
    const st = chk.allOut ? 3 : chk.anyOff ? 2 : chk.anyKerb ? 1 : 0;
    const dOpt = h.n - baseOffsetAt(this.baseLine, h.s, this.track.length);
    this.selTitle.innerHTML = `<b>Punto ${this.sel + 1} de ${this.handles.length}</b> · ${this.cornerNear(h.s)} · s ${h.s.toFixed(0)} m`;
    if (document.activeElement !== this.nInput) this.nInput.value = h.n.toFixed(2);
    this.rInput.value = h.R; this.rVal.textContent = h.R + ' m';
    const wheelsTxt = chk.wheels.map((w, k) => `${['DI', 'DD', 'TI', 'TD'][k]} ${SURF_TXT[Math.min(2, w.type)]}`).join(' · ');
    this.selInfo.innerHTML =
      `<div><span>Respecto a la óptima</span><b class="mono">${fmtM(dOpt)}</b></div>` +
      `<div><span>Margen a la línea blanca</span><b class="mono" style="color:${STATUS_COL[st]}">${fmtM(chk.minMargin)}</b></div>` +
      `<div><span>Ruedas</span><span class="mono">${wheelsTxt}</span></div>`;
  }

  // ------------------------------------------------------------------ guardar / cargar

  planJSON() { return JSON.stringify({ app: 'VD-Sim', ...this.getPlan() }, null, 1); }

  copyPlan(btn) {
    const label = btn.textContent, txt = this.planJSON();
    const done = t => { btn.textContent = t; setTimeout(() => { btn.textContent = label; }, 1800); };
    // si el portapapeles no está disponible, se muestra el JSON ya seleccionado para copiarlo a mano
    const fallback = () => {
      done('Cópialo a mano');
      const ta = el('textarea', { class: 'plan-json mono', readonly: true, rows: 6, 'aria-label': 'Plan en JSON' });
      ta.value = txt;
      this.msg.innerHTML = ''; this.msg.append(ta);
      ta.focus(); ta.select();
    };
    try { navigator.clipboard.writeText(txt).then(() => done('Copiado'), fallback); } catch { fallback(); }
  }

  savePlan() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([this.planJSON()], { type: 'application/json' }));
    a.download = 'vdsim-plan.json';
    a.click();
  }

  importFile() {
    const f = this.fileInput.files && this.fileInput.files[0];
    if (!f) return;
    f.text().then(txt => {
      const plan = JSON.parse(txt);
      if (!plan || (!Array.isArray(plan.handles) && !plan.corners)) throw new Error('no es un plan de VD-Sim');
      this.pushUndo(this.lastCommitted);
      this.onImport(plan);
      this.syncFromPlan();
      this.flash(`Plan cargado: ${(plan.handles || []).length} puntos de control, ${Object.keys(plan.corners || {}).length} curvas con ajustes.`);
    }).catch(err => this.flash('No se pudo cargar: ' + (err.message || err)))
      .finally(() => { this.fileInput.value = ''; });
  }
}
