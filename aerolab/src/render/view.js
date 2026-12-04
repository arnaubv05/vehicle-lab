// Transformación de vista (zoom/arrastre) y capa 2D superpuesta: contornos, líneas de corriente,
// separación, flechas de fuerza y de Cp, barra de escala.

export class View {
  constructor(glCanvas, overlay) {
    this.gl = glCanvas; this.ov = overlay;
    this.zoom = 1; this.cx = null; this.cy = null; // centro de la vista en coordenadas de red
    this.nx = 1; this.ny = 1;
  }

  setDomain(nx, ny) { this.nx = nx; this.ny = ny; this.reset(); }
  reset() { this.zoom = 1; this.cx = (this.nx - 1) / 2; this.cy = (this.ny - 1) / 2; }

  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const r = this.gl.getBoundingClientRect();
    this.w = Math.max(10, Math.round(r.width)); this.h = Math.max(10, Math.round(r.height));
    this.dpr = dpr;
    for (const c of [this.gl, this.ov]) {
      const W = Math.round(this.w * dpr), H = Math.round(this.h * dpr);
      if (c.width !== W || c.height !== H) { c.width = W; c.height = H; }
    }
  }

  /** Celdas por píxel CSS. */
  get cppCss() {
    const fit = Math.max(this.nx / this.w, this.ny / this.h);
    return fit / this.zoom;
  }

  /** Parámetros del shader (en píxeles de dispositivo, origen abajo a la izquierda). */
  shaderView() {
    const cpp = this.cppCss / this.dpr;
    const W = this.w * this.dpr, H = this.h * this.dpr;
    return { origin: [this.cx - W / 2 * cpp, this.cy - H / 2 * cpp], cpp, W, H };
  }

  toScreen(x, y) { const c = this.cppCss; return [this.w / 2 + (x - this.cx) / c, this.h / 2 - (y - this.cy) / c]; }
  toDomain(px, py) { const c = this.cppCss; return [this.cx + (px - this.w / 2) * c, this.cy - (py - this.h / 2) * c]; }

  zoomAt(px, py, factor) {
    const [x, y] = this.toDomain(px, py);
    this.zoom = Math.max(1, Math.min(40, this.zoom * factor));
    const c = this.cppCss;
    this.cx = x - (px - this.w / 2) * c; this.cy = y + (py - this.h / 2) * c;
    this.clamp();
  }

  pan(dx, dy) { const c = this.cppCss; this.cx -= dx * c; this.cy += dy * c; this.clamp(); }

  clamp() {
    this.cx = Math.max(0, Math.min(this.nx - 1, this.cx));
    this.cy = Math.max(0, Math.min(this.ny - 1, this.cy));
  }

  /** Dibuja la capa superpuesta. o = { bodies, streamlines, seps, probes, cpArrows, force, scale, hover, groundY, colors } */
  drawOverlay(o) {
    const ctx = this.ov.getContext('2d');
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const S = (x, y) => this.toScreen(x, y);
    // líneas de corriente
    if (o.streamlines) {
      ctx.strokeStyle = o.colors.stream; ctx.lineWidth = 1;
      for (const line of o.streamlines) {
        if (line.length < 4) continue;
        ctx.beginPath();
        let [px, py] = S(line[0], line[1]); ctx.moveTo(px, py);
        for (let k = 2; k < line.length; k += 2) { [px, py] = S(line[k], line[k + 1]); ctx.lineTo(px, py); }
        ctx.stroke();
      }
    }
    // flechas de Cp (succión hacia fuera, presión hacia dentro)
    if (o.cpArrows && o.probes && o.cp) {
      const scale = 0.06 * Math.min(this.nx, this.ny) / Math.max(1, o.cpScale || 1);
      ctx.lineWidth = 1;
      o.probes.forEach((p, k) => {
        if (k % 2) return;
        const cp = o.cp[k];
        const len = -cp * scale; // Cp < 0 → hacia fuera
        const [ax, ay] = S(p.x, p.y), [bx, by] = S(p.x + p.nx * len, p.y + p.ny * len);
        ctx.strokeStyle = cp < 0 ? o.colors.suction : o.colors.pressure;
        ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(bx, by); ctx.stroke();
      });
    }
    // contornos
    ctx.strokeStyle = o.colors.outline; ctx.lineWidth = 1.2;
    for (const b of o.bodies || []) {
      ctx.beginPath();
      b.pts.forEach((q, k) => { const [px, py] = S(q[0], q[1]); k ? ctx.lineTo(px, py) : ctx.moveTo(px, py); });
      ctx.closePath(); ctx.stroke();
    }
    if (o.groundY != null) {
      const [, gy] = S(0, o.groundY);
      ctx.strokeStyle = o.colors.ground; ctx.setLineDash(o.movingGround ? [8, 6] : []); ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(this.w, gy); ctx.stroke(); ctx.setLineDash([]);
    }
    // separación
    for (const s of o.sepMarks || []) {
      const [px, py] = S(s.x, s.y);
      ctx.fillStyle = o.colors.sep; ctx.beginPath(); ctx.arc(px, py, 4, 0, 2 * Math.PI); ctx.fill();
      ctx.font = '11px ' + o.font; ctx.textAlign = 'left'; ctx.textBaseline = 'bottom';
      ctx.fillText(s.label, px + 6, py - 2);
    }
    // flecha de fuerza
    if (o.force && Number.isFinite(o.force.cl)) {
      const [rx, ry] = S(o.force.x, o.force.y);
      const L = 60;
      const arrow = (dx, dy, col, lab) => {
        const len = Math.hypot(dx, dy);
        if (len < 2) return;
        ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.moveTo(rx, ry); ctx.lineTo(rx + dx, ry + dy); ctx.stroke();
        const a = Math.atan2(dy, dx);
        ctx.beginPath(); ctx.moveTo(rx + dx, ry + dy);
        ctx.lineTo(rx + dx - 8 * Math.cos(a - 0.4), ry + dy - 8 * Math.sin(a - 0.4));
        ctx.lineTo(rx + dx - 8 * Math.cos(a + 0.4), ry + dy - 8 * Math.sin(a + 0.4)); ctx.fill();
        ctx.font = '11px ' + o.font; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
        ctx.fillText(lab, rx + dx + 5, ry + dy);
      };
      const k = L / Math.max(0.5, Math.abs(o.force.cl), Math.abs(o.force.cd) * 4);
      arrow(0, -o.force.cl * k, o.colors.lift, o.force.cl >= 0 ? 'L' : 'carga');
      arrow(o.force.cd * k * 4, 0, o.colors.drag, 'D ×4');
    }
    // barra de escala
    if (o.scale) {
      const cellsPerM = 1 / o.scale.dx;
      let m = 1;
      const target = 120 * this.cppCss / cellsPerM; // metros que ocupan ~120 px
      const p10 = 10 ** Math.floor(Math.log10(target));
      m = [1, 2, 5, 10].map(v => v * p10).reduce((a, b) => (Math.abs(b - target) < Math.abs(a - target) ? b : a));
      const px = m * cellsPerM / this.cppCss;
      const x0 = this.w - px - 16, y0 = this.h - 16;
      ctx.strokeStyle = o.colors.outline; ctx.fillStyle = o.colors.outline; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x0 + px, y0); ctx.moveTo(x0, y0 - 4); ctx.lineTo(x0, y0 + 4); ctx.moveTo(x0 + px, y0 - 4); ctx.lineTo(x0 + px, y0 + 4); ctx.stroke();
      ctx.font = '11px ' + o.font; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom';
      ctx.fillText(m >= 1 ? `${m} m` : m >= 0.01 ? `${+(m * 100).toFixed(1)} cm` : `${+(m * 1000).toFixed(1)} mm`, x0 + px / 2, y0 - 5);
    }
    if (o.brush) {
      const [px, py] = S(o.brush.x, o.brush.y);
      ctx.strokeStyle = o.brush.erase ? o.colors.sep : o.colors.outline; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.arc(px, py, o.brush.r / this.cppCss, 0, 2 * Math.PI); ctx.stroke();
    }
  }
}

/** Líneas de corriente integradas (RK2) sobre el campo submuestreado. */
export function streamlines(field, nx, ny, seeds, { step = 1.5, maxLen = 3000 } = {}) {
  const { w, h, S, data } = field;
  const sample = (x, y) => {
    const gx = x / S - 0.5 + 0.5 / S * 0, gy = y / S - 0.5;
    const i0 = Math.max(0, Math.min(w - 2, Math.floor(gx))), j0 = Math.max(0, Math.min(h - 2, Math.floor(gy)));
    const tx = Math.max(0, Math.min(1, gx - i0)), ty = Math.max(0, Math.min(1, gy - j0));
    const g = (i, j, c) => data[4 * ((j0 + j) * w + i0 + i) + c];
    const bl = c => (1 - tx) * (1 - ty) * g(0, 0, c) + tx * (1 - ty) * g(1, 0, c) + (1 - tx) * ty * g(0, 1, c) + tx * ty * g(1, 1, c);
    return [bl(0), bl(1), bl(2)];
  };
  const lines = [];
  for (const [sx, sy, dir = 1] of seeds) {
    const pts = [sx, sy];
    let x = sx, y = sy;
    for (let k = 0; k < maxLen / step; k++) {
      const [u1, v1, s1] = sample(x, y);
      if (s1 > 0.5) break;
      const m1 = Math.hypot(u1, v1);
      if (m1 < 1e-6) break;
      const xm = x + dir * 0.5 * step * u1 / m1, ym = y + dir * 0.5 * step * v1 / m1;
      const [u2, v2] = sample(xm, ym);
      const m2 = Math.hypot(u2, v2);
      if (m2 < 1e-6) break;
      x += dir * step * u2 / m2; y += dir * step * v2 / m2;
      if (x < 1 || x > nx - 2 || y < 1 || y > ny - 2) break;
      pts.push(x, y);
    }
    lines.push(pts);
  }
  return lines;
}
