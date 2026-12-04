// Gráficas en canvas 2D: varias series, ejes, rejilla, leyenda y series de referencia discontinuas.

export function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }

export function setupCanvas(cv) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const r = cv.getBoundingClientRect();
  const w = Math.max(10, Math.round(r.width)), h = Math.max(10, Math.round(r.height));
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function niceStep(range, target = 5) {
  const raw = range / target;
  const p = 10 ** Math.floor(Math.log10(raw));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}

export const fmtNum = (v, step) => {
  const d = step >= 1 ? 0 : Math.min(4, Math.ceil(-Math.log10(step) + 0.01));
  return (Math.abs(v) < 1e-12 ? 0 : v).toFixed(d);
};

/**
 * series: [{ x: [], y: [], color, dash?, width?, label?, points?, area? }]
 * opts: { xLabel, yLabel, xRange, yRange, invertY, empty, marks: [{x, label, color}], hlines: [{y, color}], title }
 */
export class LineChart {
  constructor(canvas, opts = {}) { this.cv = canvas; this.opts = opts; this.series = []; }

  set(series, opts = {}) { this.series = series; this.dyn = opts; this.draw(); }

  draw() {
    const { ctx, w, h } = setupCanvas(this.cv);
    const o = { ...this.opts, ...this.dyn };
    ctx.clearRect(0, 0, w, h);
    const pad = { l: 44, r: 10, t: o.title ? 20 : 10, b: 30 };
    const pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const fg = css('--fg-2') || '#9aa', grid = css('--grid') || '#333', font = '11px ' + (css('--font') || 'sans-serif');
    ctx.font = font;
    if (o.title) { ctx.fillStyle = css('--fg') || '#ddd'; ctx.textAlign = 'left'; ctx.textBaseline = 'top'; ctx.fillText(o.title, pad.l, 3); }
    const all = this.series.filter(s => s && s.x && s.x.length);
    if (!all.length) {
      ctx.fillStyle = fg; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(o.empty || 'Sin datos todavía', w / 2, h / 2);
      return;
    }
    let [x0, x1] = o.xRange || [Infinity, -Infinity];
    let [y0, y1] = o.yRange || [Infinity, -Infinity];
    if (!o.xRange) for (const s of all) for (const v of s.x) { if (Number.isFinite(v)) { x0 = Math.min(x0, v); x1 = Math.max(x1, v); } }
    if (!o.yRange && o.robust) {
      // percentiles 2–98 %: los picos de los transitorios no aplastan la escala
      const vals = [];
      for (const s of all) for (let i = 0; i < s.y.length; i++) if (Number.isFinite(s.y[i]) && s.x[i] >= x0 && s.x[i] <= x1) vals.push(s.y[i]);
      vals.sort((a, b) => a - b);
      if (vals.length) { y0 = vals[Math.floor(0.02 * (vals.length - 1))]; y1 = vals[Math.ceil(0.98 * (vals.length - 1))]; }
      const m = (y1 - y0) * 0.15 || 0.1; y0 -= m; y1 += m;
      for (const hl of o.hlines || []) { y0 = Math.min(y0, hl.y); y1 = Math.max(y1, hl.y); }
    } else if (!o.yRange) {
      for (const s of all) for (let i = 0; i < s.y.length; i++) {
        const v = s.y[i];
        if (Number.isFinite(v) && s.x[i] >= x0 && s.x[i] <= x1) { y0 = Math.min(y0, v); y1 = Math.max(y1, v); }
      }
      for (const hl of o.hlines || []) { y0 = Math.min(y0, hl.y); y1 = Math.max(y1, hl.y); }
      if (!(y1 > y0)) { y0 -= 1; y1 += 1; }
      const m = (y1 - y0) * 0.08; y0 -= m; y1 += m;
    }
    if (!(x1 > x0)) { x0 -= 1; x1 += 1; }
    const X = v => pad.l + (v - x0) / (x1 - x0) * pw;
    const Y = v => o.invertY ? pad.t + (v - y0) / (y1 - y0) * ph : pad.t + ph - (v - y0) / (y1 - y0) * ph;
    // rejilla
    ctx.strokeStyle = grid; ctx.lineWidth = 1; ctx.fillStyle = fg;
    const xs = niceStep(x1 - x0, Math.max(3, Math.floor(pw / 70))), ys = niceStep(y1 - y0, Math.max(3, Math.floor(ph / 32)));
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    for (let v = Math.ceil(x0 / xs) * xs; v <= x1 + 1e-9; v += xs) {
      const px = Math.round(X(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(px, pad.t); ctx.lineTo(px, pad.t + ph); ctx.stroke();
      ctx.fillText(fmtNum(v, xs), px, pad.t + ph + 4);
    }
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = Math.ceil(y0 / ys) * ys; v <= y1 + 1e-9; v += ys) {
      const py = Math.round(Y(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(pad.l, py); ctx.lineTo(pad.l + pw, py); ctx.stroke();
      ctx.fillText(fmtNum(v, ys), pad.l - 5, py);
    }
    // eje cero
    if (y0 < 0 && y1 > 0) { ctx.strokeStyle = css('--fg-3') || '#666'; const py = Math.round(Y(0)) + 0.5; ctx.beginPath(); ctx.moveTo(pad.l, py); ctx.lineTo(pad.l + pw, py); ctx.stroke(); }
    for (const hl of o.hlines || []) {
      ctx.strokeStyle = hl.color; ctx.setLineDash([3, 3]);
      const py = Y(hl.y); ctx.beginPath(); ctx.moveTo(pad.l, py); ctx.lineTo(pad.l + pw, py); ctx.stroke(); ctx.setLineDash([]);
    }
    // etiquetas de eje
    ctx.fillStyle = fg; ctx.textAlign = 'right'; ctx.textBaseline = 'bottom';
    if (o.xLabel) ctx.fillText(o.xLabel, pad.l + pw, h - 1);
    if (o.yLabel) { ctx.save(); ctx.translate(11, pad.t + ph / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(o.yLabel, 0, 0); ctx.restore(); }
    // series
    ctx.save();
    ctx.beginPath(); ctx.rect(pad.l, pad.t, pw, ph); ctx.clip();
    for (const s of all) {
      ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = s.width || 1.6;
      ctx.setLineDash(s.dash ? [5, 4] : []);
      if (!s.pointsOnly) {
        ctx.beginPath();
        let pen = false;
        for (let i = 0; i < s.x.length; i++) {
          const vx = s.x[i], vy = s.y[i];
          if (!Number.isFinite(vx) || !Number.isFinite(vy)) { pen = false; continue; }
          const px = X(vx), py = Y(vy);
          if (!pen) { ctx.moveTo(px, py); pen = true; } else ctx.lineTo(px, py);
        }
        ctx.stroke();
      }
      if (s.points || s.pointsOnly) {
        for (let i = 0; i < s.x.length; i++) {
          if (!Number.isFinite(s.y[i])) continue;
          ctx.beginPath(); ctx.arc(X(s.x[i]), Y(s.y[i]), s.r || 2.6, 0, 2 * Math.PI); ctx.fill();
        }
      }
    }
    ctx.setLineDash([]);
    for (const m of o.marks || []) {
      if (m.x < x0 || m.x > x1) continue;
      const px = X(m.x);
      ctx.strokeStyle = m.color; ctx.setLineDash([2, 3]);
      ctx.beginPath(); ctx.moveTo(px, pad.t); ctx.lineTo(px, pad.t + ph); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = m.color; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(m.label, px + 3, pad.t + 2 + (m.row || 0) * 13);
    }
    ctx.restore();
    // leyenda
    const leg = all.filter(s => s.label);
    if (leg.length) {
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      let lx = pad.l + 8, ly = pad.t + 8;
      for (const s of leg) {
        const tw = ctx.measureText(s.label).width;
        if (lx + tw + 30 > pad.l + pw) { lx = pad.l + 8; ly += 14; }
        ctx.strokeStyle = s.color; ctx.lineWidth = 2; ctx.setLineDash(s.dash ? [4, 3] : []);
        ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(lx + 16, ly); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = css('--fg') || '#ddd'; ctx.fillText(s.label, lx + 20, ly);
        lx += tw + 34;
      }
    }
    this.map = { X, Y, x0, x1, y0, y1, pad, pw, ph };
  }
}
