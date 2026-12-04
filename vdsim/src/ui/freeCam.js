// Cámara libre cenital controlada con el ratón: rueda = zoom hacia el cursor, arrastrar = mover la vista,
// doble clic = ver el circuito completo. Solo actúa cuando el render está en modo 'free'.
// Un "interceptor" (el editor de trazada) puede quedarse con el clic antes que la cámara.

export class FreeCam {
  constructor(canvas, renderer) {
    this.canvas = canvas; this.r = renderer;
    this.interceptor = null;          // (ev) => true si el editor consume el clic
    this.drag = null;
    canvas.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    canvas.addEventListener('pointerdown', e => this.onDown(e));
    window.addEventListener('pointermove', e => this.onMove(e));
    window.addEventListener('pointerup', e => this.onUp(e));
    canvas.addEventListener('dblclick', e => { if (this.active()) { e.preventDefault(); this.overview(); } });
    canvas.addEventListener('contextmenu', e => { if (this.active()) e.preventDefault(); });
  }

  active() { return this.r.camMode === 'free'; }

  /** Centra la vista en (x, y) a una altura h [m]. */
  focus(x, y, h = 160) {
    this.r.setFreeView({ x, y, h });
    if (this.r.camMode !== 'free') this.r.setCamera('free');
  }

  overview() {
    const t = this.r.track;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (let i = 0; i < t.N; i++) { minx = Math.min(minx, t.x[i]); maxx = Math.max(maxx, t.x[i]); miny = Math.min(miny, t.y[i]); maxy = Math.max(maxy, t.y[i]); }
    const asp = (this.canvas.clientWidth || 800) / (this.canvas.clientHeight || 600);
    const span = Math.max(maxy - miny, (maxx - minx) / asp) * 1.12;
    this.focus((minx + maxx) / 2, (miny + maxy) / 2, span / (2 * Math.tan(22.5 * Math.PI / 180)));
  }

  onWheel(e) {
    if (!this.active()) return;
    e.preventDefault();
    const f = this.r.free;
    const before = this.r.screenToGround(e.clientX, e.clientY);
    const factor = Math.exp(Math.sign(e.deltaY) * Math.min(Math.abs(e.deltaY), 120) / 120 * 0.18);
    const h = Math.max(18, Math.min(2000, f.h * factor));
    const real = h / f.h;
    // mantener fijo el punto del suelo bajo el cursor
    if (before) this.r.setFreeView({ x: before.x + (f.x - before.x) * real, y: before.y + (f.y - before.y) * real, h });
    else this.r.setFreeView({ h });
  }

  onDown(e) {
    if (!this.active()) return;
    if (this.interceptor && this.interceptor(e)) return;
    const p = this.r.screenToGround(e.clientX, e.clientY);
    if (!p) return;
    this.drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, fx: this.r.free.x, fy: this.r.free.y, mpp: this.r.metersPerPixel(), moved: false };
    this.canvas.setPointerCapture(e.pointerId);
    this.canvas.style.cursor = 'grabbing';
  }

  onMove(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
    if (Math.abs(dx) + Math.abs(dy) > 3) d.moved = true;
    // cámara cenital con "arriba" = norte: un píxel a la derecha = +x, hacia abajo = −y
    this.r.setFreeView({ x: d.fx - dx * d.mpp, y: d.fy + dy * d.mpp });
  }

  onUp(e) {
    const d = this.drag;
    if (!d || e.pointerId !== d.id) return;
    this.drag = null;
    this.canvas.style.cursor = '';
  }
}
