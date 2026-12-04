// HUD sobre la vista 3D: cronometraje, velocímetro, marcha/rpm, pedales, minimapa y avisos.
import { el, fmtLap, fmtDelta } from './dom.js';
import { setupCanvas } from './charts.js';
import { channelAt } from '../sim/telemetry.js';

export class HUD {
  constructor(root, track, line) {
    this.root = root; this.track = track; this.line = line;
    this.timing = el('div', { class: 'hud-timing' });
    this.speedo = el('div', { class: 'hud-speedo' });
    this.msg = el('div', { class: 'hud-msg', role: 'status' });
    this.mini = el('canvas', { class: 'hud-mini', 'aria-label': 'Minimapa' });
    this.info = el('div', { class: 'hud-info' });
    root.append(this.timing, this.speedo, this.msg, this.mini, this.info);
    this.speedo.innerHTML = `
      <div class="sp-val mono" id="spVal">0</div><div class="sp-unit">km/h</div>
      <div class="sp-gear mono" id="spGear">N</div>
      <div class="sp-rpm"><div id="spRpm"></div></div>
      <div class="sp-pedals"><div class="ped thr"><div id="spThr"></div></div><div class="ped brk"><div id="spBrk"></div></div></div>`;
    this.q = id => this.speedo.querySelector('#' + id);
    this.cursorD = null;
    this.buildMini();
  }

  buildMini() {
    const t = this.track;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (let i = 0; i < t.N; i++) { minx = Math.min(minx, t.x[i]); maxx = Math.max(maxx, t.x[i]); miny = Math.min(miny, t.y[i]); maxy = Math.max(maxy, t.y[i]); }
    this.bb = { minx, maxx, miny, maxy };
  }

  drawMini(veh, ghost) {
    const { ctx, w, h } = setupCanvas(this.mini);
    ctx.clearRect(0, 0, w, h);
    const { minx, maxx, miny, maxy } = this.bb;
    const s = Math.min((w - 16) / (maxx - minx), (h - 16) / (maxy - miny));
    const ox = (w - s * (maxx - minx)) / 2, oy = (h - s * (maxy - miny)) / 2;
    const P = (x, y) => [ox + (x - minx) * s, h - oy - (y - miny) * s];
    const t = this.track;
    ctx.lineWidth = 5; ctx.strokeStyle = 'rgba(15,20,28,0.75)'; ctx.beginPath();
    for (let i = 0; i <= t.N; i += 3) { const [x, y] = P(t.x[i % t.N], t.y[i % t.N]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.closePath(); ctx.stroke();
    ctx.lineWidth = 2; ctx.strokeStyle = 'rgba(230,237,243,0.85)'; ctx.stroke();
    // sectores y meta
    for (const [k, sc] of t.sectors.entries()) {
      const i = t.indexOf(sc); const [x, y] = P(t.x[i], t.y[i]);
      ctx.fillStyle = k === 0 ? '#ffffff' : '#f4d35e'; ctx.fillRect(x - 2.5, y - 2.5, 5, 5);
    }
    if (ghost) { const [x, y] = P(ghost.x, ghost.y); ctx.fillStyle = '#f4d35e'; ctx.beginPath(); ctx.arc(x, y, 3.5, 0, 7); ctx.fill(); }
    const [x, y] = P(veh.x, veh.y);
    ctx.fillStyle = '#ff4d4d'; ctx.beginPath(); ctx.arc(x, y, 4.5, 0, 7); ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.2; ctx.stroke();
  }

  update(sim, best, mode, camLabel, fps, quality = 2) {
    const v = sim.veh;
    const sp = v.speed * 3.6;
    this.q('spVal').textContent = sp.toFixed(0);
    this.q('spGear').textContent = v.gear;
    this.q('spRpm').style.width = `${Math.min(100, v.rpm / sim.car.p.engine.limiter * 100)}%`;
    this.q('spRpm').classList.toggle('hot', v.rpm > 10000);
    this.q('spThr').style.height = `${v.throttle * 100}%`;
    this.q('spBrk').style.height = `${v.brake * 100}%`;
    // cronometraje
    let delta = NaN;
    if (best && sim.lapActive && best.data) {
      const tb = channelAt(best, 't', sim.lapDist);
      if (Number.isFinite(tb)) delta = sim.lapTime - tb;
    }
    const last = sim.lastLap;
    const secs = sim.sectorTimes;
    const sectorTxt = [0, 1, 2].map(k => {
      let t = NaN;
      if (k === 0 && secs[0] != null) t = secs[0];
      if (k === 1 && secs[1] != null) t = secs[1] - secs[0];
      const bt = best ? best.sectors[k] : NaN;
      const cls = Number.isFinite(t) && Number.isFinite(bt) ? (t <= bt ? 'g' : 'y') : '';
      return `<span class="sec ${cls}">S${k + 1} ${Number.isFinite(t) ? t.toFixed(2) : '—'}</span>`;
    }).join('');
    if (!this.tEls) {
      this.timing.innerHTML = `
        <div class="row1"><span class="lbl">VUELTA</span><span class="mono big" data-k="lap"></span><span class="mono delta" data-k="delta"></span></div>
        <div class="row2"><span class="lbl">ÚLTIMA</span><span class="mono" data-k="last"></span><span class="lbl">MEJOR</span><span class="mono" data-k="best"></span></div>
        <div class="row3" data-k="secs"></div>`;
      this.tEls = Object.fromEntries(Array.from(this.timing.querySelectorAll('[data-k]')).map(e => [e.dataset.k, e]));
    }
    const T = this.tEls;
    T.lap.textContent = sim.lapActive ? fmtLap(sim.lapTime) : 'salida';
    T.delta.textContent = Number.isFinite(delta) ? fmtDelta(delta, 2) : '';
    T.delta.className = 'mono delta ' + (delta < 0 ? 'g' : delta > 0 ? 'r' : '');
    const lastTxt = last ? fmtLap(last.time) + (last.valid ? '' : ' ✗') : '—';
    if (T.last.textContent !== lastTxt) T.last.textContent = lastTxt;
    const bestTxt = best ? fmtLap(best.time) : '—';
    if (T.best.textContent !== bestTxt) T.best.textContent = bestTxt;
    const secHtml = sectorTxt + (sim.invalid && sim.lapActive ? '<span class="sec r">INVÁLIDA</span>' : '');
    if (secHtml !== this._secHtml) { T.secs.innerHTML = secHtml; this._secHtml = secHtml; }
    const info = `<span>${mode === 'auto' ? 'PILOTO AUTOMÁTICO' : 'MANUAL'}</span><span>${camLabel}</span><span>${fps.toFixed(0)} fps · calidad ${['baja', 'media', 'alta'][quality]}</span>`;
    if (info !== this._info) { this.info.innerHTML = info; this._info = info; }
  }

  message(text, cls = '') { this.msg.textContent = text || ''; this.msg.className = 'hud-msg ' + cls + (text ? ' show' : ''); }
}
