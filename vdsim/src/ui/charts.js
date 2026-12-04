// Gráficas en canvas 2D: canales vs distancia (estilo adquisición de datos de competición) con superposición de dos vueltas y delta-time,
// diagrama g-g y trazas temporales en vivo.

import { deltaTime } from '../sim/telemetry.js';

function setupCanvas(cv) {
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = cv.clientWidth, h = cv.clientHeight;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

const css = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export class DistanceChart {
  constructor(canvas, panes, trackLength) {
    this.cv = canvas; this.panes = panes; this.L = trackLength;
    this.x0 = 0; this.x1 = trackLength;
    this.visible = new Set(panes.filter(p => p.default !== false).map(p => p.id));
    this.cursor = null; this.data = {};
    this.paneH = 78;
    this.onCursor = null;
    let drag = null;
    canvas.addEventListener('mousemove', e => {
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left;
      if (drag) {
        const dx = (x - drag.x) / (r.width - this.left) * (drag.x1 - drag.x0);
        this.x0 = Math.max(0, drag.x0 - dx); this.x1 = Math.min(this.L, this.x0 + (drag.x1 - drag.x0));
        this.x0 = this.x1 - (drag.x1 - drag.x0);
      }
      this.cursor = this.xToD(x, r.width);
      if (this.onCursor) this.onCursor(this.cursor);
      this.draw();
    });
    canvas.addEventListener('mouseleave', () => { this.cursor = null; drag = null; if (this.onCursor) this.onCursor(null); this.draw(); });
    canvas.addEventListener('mousedown', e => { const r = canvas.getBoundingClientRect(); drag = { x: e.clientX - r.left, x0: this.x0, x1: this.x1 }; });
    window.addEventListener('mouseup', () => { drag = null; });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const d = this.xToD(e.clientX - r.left, r.width);
      const f = e.deltaY > 0 ? 1.25 : 0.8;
      let w = Math.min(this.L, Math.max(150, (this.x1 - this.x0) * f));
      this.x0 = Math.max(0, d - (d - this.x0) * w / (this.x1 - this.x0));
      this.x1 = Math.min(this.L, this.x0 + w); this.x0 = Math.max(0, this.x1 - w);
      this.draw();
    }, { passive: false });
    canvas.addEventListener('dblclick', () => { this.x0 = 0; this.x1 = this.L; this.draw(); });
    this.left = 46; this.right = 112;
  }

  xToD(x, w) { return this.x0 + (x - this.left) / (w - this.left - this.right) * (this.x1 - this.x0); }

  /** @param d {A: lap, B: lap|null} (lap = {data, n, ds}) */
  setData(d) {
    this.data = d;
    this.delta = d.A && d.B && d.A.n > 2 && d.B.n > 2 ? deltaTime(d.B, d.A) : null;   // A − B (positivo: A más lenta)
  }

  requiredHeight() { return this.panes.filter(p => this.visible.has(p.id)).length * this.paneH + 18; }

  draw() {
    const cv = this.cv;
    if (!cv.clientWidth) return;
    const need = this.requiredHeight();
    if (Math.abs(cv.clientHeight - need) > 1) cv.style.height = need + 'px';
    const { ctx, w, h } = setupCanvas(cv);
    const bg = css('--chart-bg') || '#0b0f14', grid = css('--chart-grid') || '#1f2a36', txt = css('--muted') || '#8b98a8', fg = css('--fg') || '#e6edf3';
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    const L = this.left, R = w - this.right;
    const X = d => L + (d - this.x0) / (this.x1 - this.x0) * (R - L);
    const panes = this.panes.filter(p => this.visible.has(p.id));
    const { A, B } = this.data;
    ctx.font = '11px ui-monospace, "Cascadia Mono", Consolas, monospace';
    // eje de distancia (abajo)
    const step = niceStep((this.x1 - this.x0) / 8);
    panes.forEach((pane, pi) => {
      const y0 = pi * this.paneH + 2, y1 = y0 + this.paneH - 6;
      // rango vertical
      let lo = Infinity, hi = -Infinity;
      const series = [];
      if (pane.delta) {
        if (this.delta) series.push({ arr: this.delta, n: this.delta.length, ds: A.ds, color: pane.color || '#f4d35e', solid: true });
      } else {
        for (const ch of pane.channels) {
          if (A && A.data && A.data[ch.key]) series.push({ arr: A.data[ch.key], n: A.n, ds: A.ds, color: ch.color, solid: true, ch });
          if (B && B.data && B.data[ch.key]) series.push({ arr: B.data[ch.key], n: B.n, ds: B.ds, color: ch.color, solid: false, ch });
        }
      }
      for (const s of series) {
        const i0 = Math.max(0, Math.floor(this.x0 / s.ds)), i1 = Math.min(s.n - 1, Math.ceil(this.x1 / s.ds));
        for (let i = i0; i <= i1; i++) { const v = s.arr[i]; if (v < lo) lo = v; if (v > hi) hi = v; }
      }
      if (pane.range) { lo = Math.min(lo, pane.range[0]); hi = Math.max(hi, pane.range[1]); }
      if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
      if (pane.delta) { const m = Math.max(Math.abs(lo), Math.abs(hi), 0.1); lo = -m; hi = m; }
      if (hi - lo < 1e-6) { hi += 1; lo -= 1; }
      const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
      const Y = v => y1 - (v - lo) / (hi - lo) * (y1 - y0);
      // marco y rejilla
      ctx.strokeStyle = grid; ctx.lineWidth = 1;
      ctx.strokeRect(L + 0.5, y0 + 0.5, R - L, y1 - y0);
      ctx.beginPath();
      for (let d = Math.ceil(this.x0 / step) * step; d <= this.x1; d += step) { ctx.moveTo(Math.round(X(d)) + 0.5, y0); ctx.lineTo(Math.round(X(d)) + 0.5, y1); }
      if (pane.delta || lo < 0 && hi > 0) { ctx.moveTo(L, Math.round(Y(0)) + 0.5); ctx.lineTo(R, Math.round(Y(0)) + 0.5); }
      ctx.stroke();
      // escala
      ctx.fillStyle = txt; ctx.textAlign = 'right';
      ctx.fillText(fmtAxis(hi - pad), L - 4, y0 + 10);
      ctx.fillText(fmtAxis(lo + pad), L - 4, y1 - 2);
      // título
      ctx.textAlign = 'left'; ctx.fillStyle = fg;
      ctx.fillText(pane.title + (pane.unit ? ` [${pane.unit}]` : ''), L + 6, y0 + 12);
      // series
      ctx.save();
      ctx.beginPath(); ctx.rect(L, y0, R - L, y1 - y0); ctx.clip();
      for (const s of series) {
        ctx.strokeStyle = s.color; ctx.globalAlpha = s.solid ? 1 : 0.75;
        ctx.setLineDash(s.solid ? [] : [5, 3]);
        ctx.lineWidth = s.solid ? 1.4 : 1.2;
        ctx.beginPath();
        const i0 = Math.max(0, Math.floor(this.x0 / s.ds)), i1 = Math.min(s.n - 1, Math.ceil(this.x1 / s.ds));
        const stride = Math.max(1, Math.floor((i1 - i0) / ((R - L) * 1.5)));
        for (let i = i0; i <= i1; i += stride) { const px = X(i * s.ds), py = Y(s.arr[i]); i === i0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py); }
        ctx.stroke();
      }
      ctx.restore(); ctx.globalAlpha = 1; ctx.setLineDash([]);
      // leyenda / valores en el cursor
      ctx.textAlign = 'left';
      let ly = y0 + 12;
      const d = this.cursor;
      if (pane.delta) {
        const v = d != null && this.delta ? sampleArr(this.delta, A.ds, d) : (this.delta ? this.delta[this.delta.length - 1] : NaN);
        ctx.fillStyle = pane.color || '#f4d35e';
        ctx.fillText(`A−B ${Number.isFinite(v) ? (v >= 0 ? '+' : '') + v.toFixed(3) + ' s' : '—'}`, R + 6, ly);
      } else {
        for (const ch of pane.channels) {
          ctx.fillStyle = ch.color;
          const va = A && A.data ? (d != null ? sampleArr(A.data[ch.key], A.ds, d, A.n) : A.data[ch.key][A.n - 1]) : NaN;
          const vb = B && B.data && d != null ? sampleArr(B.data[ch.key], B.ds, d, B.n) : NaN;
          ctx.fillText(`${ch.short || ch.label} ${fmtVal(va)}${B ? ' | ' + fmtVal(vb) : ''}`, R + 6, ly);
          ly += 12;
          if (ly > y1) break;
        }
      }
    });
    if (!A && !B) {
      ctx.fillStyle = txt; ctx.textAlign = 'center'; ctx.font = '12px system-ui, sans-serif';
      ctx.fillText('Sin datos todavía: la telemetría de la vuelta empieza al cruzar la línea de meta.', (L + R) / 2, this.paneH * 0.55);
      ctx.font = '11px ui-monospace, "Cascadia Mono", Consolas, monospace';
    }
    // cursor
    if (this.cursor != null) {
      ctx.strokeStyle = '#ffffffaa'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(X(this.cursor)) + 0.5, 0); ctx.lineTo(Math.round(X(this.cursor)) + 0.5, h - 16); ctx.stroke();
    }
    // eje de distancia
    ctx.fillStyle = txt; ctx.textAlign = 'center';
    for (let d = Math.ceil(this.x0 / step) * step; d <= this.x1; d += step) ctx.fillText(`${d} m`, X(d), h - 4);
    if (this.cursor != null) { ctx.fillStyle = fg; ctx.fillText(`${this.cursor.toFixed(0)} m`, X(this.cursor), h - 4); }
  }
}

function sampleArr(arr, ds, d, n = arr.length) {
  if (!arr || n < 2) return NaN;
  const f = d / ds, i = Math.floor(f);
  if (i < 0) return arr[0];
  if (i >= n - 1) return NaN;
  return arr[i] + (f - i) * (arr[i + 1] - arr[i]);
}
function fmtVal(v) { if (!Number.isFinite(v)) return '—'; const a = Math.abs(v); return a >= 1000 ? v.toFixed(0) : a >= 100 ? v.toFixed(0) : a >= 10 ? v.toFixed(1) : v.toFixed(2); }
function fmtAxis(v) { const a = Math.abs(v); return a >= 1000 ? (v / 1000).toFixed(1) + 'k' : a >= 10 ? v.toFixed(0) : v.toFixed(1); }
function niceStep(x) { const p = Math.pow(10, Math.floor(Math.log10(x))); const m = x / p; return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p; }

/** Diagrama g-g: nube de la vuelta A, B (referencia) y estela en vivo. */
export class GGChart {
  constructor(canvas) { this.cv = canvas; this.trail = []; this.maxG = 4.5; }
  push(ax, ay) { this.trail.push(ax, ay); if (this.trail.length > 600) this.trail.splice(0, 2); }
  draw(A, B) {
    const { ctx, w, h } = setupCanvas(this.cv);
    const bg = css('--chart-bg') || '#0b0f14';
    ctx.fillStyle = bg; ctx.fillRect(0, 0, w, h);
    const cx = w / 2, cy = h / 2 + 6, r = Math.min(w, h - 20) / 2 - 6, G = this.maxG;
    const P = (ax, ay) => [cx + ay / G * r, cy - ax / G * r];
    ctx.strokeStyle = css('--chart-grid') || '#1f2a36'; ctx.fillStyle = css('--muted') || '#8b98a8';
    ctx.font = '10px ui-monospace, Consolas, monospace'; ctx.textAlign = 'left';
    for (let g = 1; g <= 4; g++) { ctx.beginPath(); ctx.arc(cx, cy, g / G * r, 0, 2 * Math.PI); ctx.stroke(); ctx.fillText(`${g}g`, cx + 2, cy - g / G * r + 10); }
    ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
    const cloud = (lap, color, every = 2) => {
      if (!lap || !lap.data) return;
      ctx.fillStyle = color;
      for (let i = 0; i < lap.n; i += every) { const [x, y] = P(lap.data.ax[i], lap.data.ay[i]); ctx.fillRect(x - 1, y - 1, 2, 2); }
    };
    cloud(B, '#f28e2b88'); cloud(A, '#4e9fff99');
    const t = this.trail;
    ctx.strokeStyle = '#ffffffcc'; ctx.lineWidth = 1.5; ctx.beginPath();
    for (let i = 0; i < t.length; i += 2) { const [x, y] = P(t[i], t[i + 1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.stroke();
    if (t.length) { const [x, y] = P(t[t.length - 2], t[t.length - 1]); ctx.fillStyle = '#ff4d4d'; ctx.beginPath(); ctx.arc(x, y, 4, 0, 7); ctx.fill(); }
    ctx.fillStyle = css('--fg') || '#e6edf3'; ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillText('g-g  (x: lateral, y: longitudinal)', 6, 12);
    if (t.length) ctx.fillText(`ax ${t[t.length - 2].toFixed(2)}  ay ${t[t.length - 1].toFixed(2)}`, 6, h - 4);
  }
}

/** Trazas temporales en vivo (ventana deslizante). */
export class TraceChart {
  constructor(canvas, series, { window = 6, range = null, title = '' } = {}) {
    this.cv = canvas; this.series = series; this.win = window; this.range = range; this.title = title;
    this.buf = series.map(() => []); this.t = [];
  }
  push(t, values) {
    this.t.push(t); values.forEach((v, i) => this.buf[i].push(v));
    while (this.t.length && this.t[0] < t - this.win) { this.t.shift(); this.buf.forEach(b => b.shift()); }
  }
  clear() { this.t = []; this.buf = this.series.map(() => []); }
  draw(extra) {
    const { ctx, w, h } = setupCanvas(this.cv);
    ctx.fillStyle = css('--chart-bg') || '#0b0f14'; ctx.fillRect(0, 0, w, h);
    const L = 34, R = w - 4, T = 16, Bt = h - 4;
    let lo = this.range ? this.range[0] : Infinity, hi = this.range ? this.range[1] : -Infinity;
    if (!this.range) for (const b of this.buf) for (const v of b) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    if (!Number.isFinite(lo)) { lo = -1; hi = 1; }
    const Y = v => Bt - (Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo) * (Bt - T);
    const t1 = this.t.length ? this.t[this.t.length - 1] : 0, t0 = t1 - this.win;
    const X = t => L + (t - t0) / this.win * (R - L);
    ctx.strokeStyle = css('--chart-grid') || '#1f2a36'; ctx.strokeRect(L + 0.5, T + 0.5, R - L, Bt - T);
    if (lo < 0 && hi > 0) { ctx.beginPath(); ctx.moveTo(L, Y(0)); ctx.lineTo(R, Y(0)); ctx.stroke(); }
    ctx.fillStyle = css('--muted') || '#8b98a8'; ctx.font = '10px ui-monospace, Consolas, monospace'; ctx.textAlign = 'right';
    ctx.fillText(hi.toFixed(0), L - 3, T + 8); ctx.fillText(lo.toFixed(0), L - 3, Bt);
    this.series.forEach((s, i) => {
      const b = this.buf[i];
      ctx.strokeStyle = s.color; ctx.lineWidth = 1.4; ctx.beginPath();
      b.forEach((v, j) => { const x = X(this.t[j]), y = Y(v); j ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
      ctx.stroke();
    });
    ctx.textAlign = 'left'; let x = 6;
    ctx.fillStyle = css('--fg') || '#e6edf3'; ctx.font = '11px ui-monospace, Consolas, monospace';
    ctx.fillText(this.title, x, 12); x += ctx.measureText(this.title).width + 10;
    this.series.forEach((s, i) => {
      const b = this.buf[i]; const v = b.length ? b[b.length - 1] : NaN;
      ctx.fillStyle = s.color; const lbl = `${s.label} ${Number.isFinite(v) ? v.toFixed(1) : '—'}`;
      ctx.fillText(lbl, x, 12); x += ctx.measureText(lbl).width + 10;
    });
    if (extra) { ctx.fillStyle = extra.color; ctx.textAlign = 'right'; ctx.fillText(extra.text, R - 2, Bt - 4); }
  }
}

export { setupCanvas, css };
