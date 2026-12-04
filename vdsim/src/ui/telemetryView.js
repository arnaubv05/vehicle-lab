// Telemetría de competición: widgets en vivo (g-g, cargas por rueda, derivas, aero) y canales vs distancia
// con superposición de dos vueltas (A continua, B discontinua) y delta-time.
import { DistanceChart, GGChart, TraceChart, setupCanvas, css } from './charts.js';
import { el, fmtLap } from './dom.js';

export const PANES = [
  { id: 'speed', title: 'Velocidad', unit: 'km/h', channels: [{ key: 'speed', label: 'v', color: '#4e9fff' }] },
  { id: 'delta', title: 'Delta-time A−B', unit: 's', delta: true, color: '#f4d35e' },
  { id: 'pedals', title: 'Acelerador / freno', unit: '%', channels: [{ key: 'thr', label: 'gas', color: '#34d399' }, { key: 'brk', label: 'freno', color: '#ff6b6b' }], range: [0, 100] },
  { id: 'steer', title: 'Ángulo de rueda', unit: '°', channels: [{ key: 'steer', label: 'δ', color: '#c084fc' }] },
  { id: 'gear', title: 'Marcha / régimen', unit: '', channels: [{ key: 'gear', label: 'marcha', color: '#e6edf3' }], default: false },
  { id: 'gy', title: 'Aceleración lateral', unit: 'g', channels: [{ key: 'ay', label: 'ay', color: '#22d3ee' }] },
  { id: 'gx', title: 'Aceleración longitudinal', unit: 'g', channels: [{ key: 'ax', label: 'ax', color: '#fb923c' }], default: false },
  { id: 'slip', title: 'Ángulos de deriva', unit: '°', channels: [{ key: 'aF', label: 'α del', color: '#4e9fff' }, { key: 'aR', label: 'α tras', color: '#ff6b6b' }, { key: 'beta', label: 'β', color: '#e6edf3' }] },
  { id: 'loads', title: 'Carga por rueda', unit: 'N', channels: [{ key: 'FzFL', label: 'FL', color: '#60a5fa' }, { key: 'FzFR', label: 'FR', color: '#a78bfa' }, { key: 'FzRL', label: 'RL', color: '#f87171' }, { key: 'FzRR', label: 'RR', color: '#fbbf24' }] },
  { id: 'aero', title: 'Downforce', unit: 'N', channels: [{ key: 'downF', label: 'del', color: '#4e9fff' }, { key: 'downR', label: 'tras', color: '#ff6b6b' }, { key: 'drag', label: 'drag', color: '#94a3b8' }] },
  { id: 'ride', title: 'Altura de marcha', unit: 'mm', channels: [{ key: 'rhF', label: 'del', color: '#4e9fff' }, { key: 'rhR', label: 'tras', color: '#ff6b6b' }], default: false },
  { id: 'kappa', title: 'Deslizamiento longitudinal', unit: '%', channels: [{ key: 'kF', label: 'del', color: '#4e9fff' }, { key: 'kR', label: 'tras', color: '#ff6b6b' }], default: false },
];

export class TelemetryView {
  constructor(root, { trackLength, onCursor, onSelect }) {
    this.root = root; this.onSelect = onSelect;
    root.innerHTML = '';
    // widgets en vivo
    const live = el('div', { class: 'tele-live' });
    this.ggCv = el('canvas', { class: 'w-gg', 'aria-label': 'Diagrama g-g' });
    this.loadsCv = el('canvas', { class: 'w-loads', 'aria-label': 'Cargas por rueda' });
    this.slipCv = el('canvas', { class: 'w-slip', 'aria-label': 'Ángulos de deriva en vivo' });
    this.aeroCv = el('canvas', { class: 'w-aero', 'aria-label': 'Aerodinámica en vivo' });
    live.append(this.ggCv, this.loadsCv, this.slipCv, this.aeroCv);
    this.gg = new GGChart(this.ggCv);
    this.slip = new TraceChart(this.slipCv, [
      { label: 'α del', color: '#4e9fff' }, { label: 'α tras', color: '#ff6b6b' }, { label: 'β', color: '#e6edf3' }], { window: 6, range: [-12, 12], title: 'Deriva [°]' });
    // canales vs distancia
    const right = el('div', { class: 'tele-charts' });
    this.selA = el('select', { 'aria-label': 'Vuelta A', onchange: () => this.onSelect('A', this.selA.value) });
    this.selB = el('select', { 'aria-label': 'Vuelta B', onchange: () => this.onSelect('B', this.selB.value) });
    this.chips = el('div', { class: 'chips' });
    const bar = el('div', { class: 'tele-bar' },
      el('span', { class: 'lapA' }, 'A'), this.selA, el('span', { class: 'lapB' }, 'B'), this.selB, this.chips);
    this.chartWrap = el('div', { class: 'chart-scroll' });
    this.chartCv = el('canvas', { class: 'dist-chart', 'aria-label': 'Canales de telemetría frente a distancia' });
    this.chartWrap.append(this.chartCv);
    right.append(bar, this.chartWrap,
      el('div', { class: 'muted tiny' }, 'Rueda del ratón: zoom · arrastrar: desplazar · doble clic: vuelta completa'));
    root.append(live, right);
    this.chart = new DistanceChart(this.chartCv, PANES, trackLength);
    this.chart.onCursor = onCursor;
    for (const p of PANES) {
      const c = el('button', { class: 'chip-btn' + (this.chart.visible.has(p.id) ? ' on' : ''), onclick: () => {
        if (this.chart.visible.has(p.id)) this.chart.visible.delete(p.id); else this.chart.visible.add(p.id);
        c.classList.toggle('on'); this.chart.draw();
      } }, p.title.split(' ')[0]);
      this.chips.append(c);
    }
  }

  setLaps(laps, A, B, liveLabel) {
    const opt = (sel, cur, allowLive) => {
      sel.innerHTML = '';
      if (allowLive) sel.append(el('option', { value: 'live', selected: cur === 'live' }, liveLabel || 'Vuelta en curso'));
      sel.append(el('option', { value: 'none', selected: cur == null }, '—'));
      for (const l of [...laps].reverse()) sel.append(el('option', { value: String(l.id), selected: cur && cur.id === l.id }, `#${l.id}  ${fmtLap(l.time)}${l.valid ? '' : ' ✗'}`));
    };
    opt(this.selA, A, true); opt(this.selB, B, true);
  }

  drawCharts(A, B) { this.chart.setData({ A, B }); this.chart.draw(); }

  /** Widgets en vivo (llamar a ~20 Hz). */
  drawLive(veh, car, lapA, lapB) {
    const D = 180 / Math.PI;
    this.gg.push(veh.ax / 9.81, veh.ay / 9.81);
    this.gg.draw(lapA, lapB);
    const aF = -0.5 * (veh.alpha[0] + veh.alpha[1]) * D, aR = -0.5 * (veh.alpha[2] + veh.alpha[3]) * D;
    this.slip.push(veh.time, [aF, aR, veh.beta * D]);
    const us = Math.abs(aF) - Math.abs(aR);
    const ayg = Math.abs(veh.ay / 9.81);
    const word = ayg < 0.4 ? '' : us > 0.6 ? 'SUBVIRAJE' : us < -0.6 ? 'SOBREVIRAJE' : 'NEUTRO';
    this.slip.draw(word ? { text: `${word} (αF−αR ${us >= 0 ? '+' : ''}${us.toFixed(1)}°)`, color: word === 'SUBVIRAJE' ? '#4e9fff' : word === 'SOBREVIRAJE' ? '#ff6b6b' : '#34d399' } : null);
    this.drawLoads(veh, car);
    this.drawAero(veh, car);
  }

  drawLoads(veh, car) {
    const { ctx, w, h } = setupCanvas(this.loadsCv);
    ctx.fillStyle = css('--chart-bg'); ctx.fillRect(0, 0, w, h);
    ctx.font = '11px ui-monospace, Consolas, monospace'; ctx.fillStyle = css('--fg'); ctx.textAlign = 'left';
    ctx.fillText('Carga por rueda [N]', 6, 12);
    const cx = w / 2, top = 22, bot = h - 18;
    const cy = (top + bot) / 2;
    const tw = Math.max(12, Math.min(22, w * 0.08)), th = Math.max(22, Math.min(44, (bot - top) * 0.36));
    const sx = Math.min(w * 0.16, 46), sy = (bot - top) / 2 - th / 2 - 6;
    // chasis esquemático
    ctx.strokeStyle = css('--chart-grid'); ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(cx, cy - sy - 8); ctx.lineTo(cx, cy + sy + 6); ctx.moveTo(cx - sx, cy - sy); ctx.lineTo(cx + sx, cy - sy); ctx.moveTo(cx - sx, cy + sy); ctx.lineTo(cx + sx, cy + sy); ctx.stroke();
    const pos = [[-sx, -sy], [sx, -sy], [-sx, sy], [sx, sy]];
    const Fz0 = car.Fz0;
    const D = 180 / Math.PI;
    ctx.font = '10px ui-monospace, Consolas, monospace';
    for (let i = 0; i < 4; i++) {
      const F = veh.Fz[i], r = F / (Fz0[i] * 3.2);
      const col = `hsl(${Math.max(0, 220 - 220 * Math.min(1, r))}, 80%, 55%)`;
      const [dx, dy] = pos[i];
      ctx.fillStyle = '#20262e'; ctx.fillRect(cx + dx - tw / 2, cy + dy - th / 2, tw, th);
      const fill = Math.min(1, F / (Fz0[i] * 4));
      ctx.fillStyle = col; ctx.fillRect(cx + dx - tw / 2, cy + dy + th / 2 - th * fill, tw, th * fill);
      ctx.textAlign = dx < 0 ? 'right' : 'left';
      const tx = cx + dx + (dx < 0 ? -tw / 2 - 4 : tw / 2 + 4);
      ctx.fillStyle = css('--fg'); ctx.fillText(F.toFixed(0), tx, cy + dy - 2);
      ctx.fillStyle = css('--muted'); ctx.fillText(`α${(-veh.alpha[i] * D).toFixed(1)}°`, tx, cy + dy + 10);
    }
    const front = veh.Fz[0] + veh.Fz[1], rear = veh.Fz[2] + veh.Fz[3], tot = front + rear;
    const dF = Math.abs(veh.Fz[1] - veh.Fz[0]) * car.p.tf, dR = Math.abs(veh.Fz[3] - veh.Fz[2]) * car.p.tr;
    ctx.textAlign = 'center'; ctx.fillStyle = css('--fg');
    const lltd = Math.abs(veh.ay) > 3 && dF + dR > 300 ? `${(dF / (dF + dR) * 100).toFixed(0)} %` : '—';
    ctx.fillText(`Del ${(front / tot * 100).toFixed(1)} % · LLTD ${lltd}`, cx, h - 5);
  }

  drawAero(veh, car) {
    const { ctx, w, h } = setupCanvas(this.aeroCv);
    ctx.fillStyle = css('--chart-bg'); ctx.fillRect(0, 0, w, h);
    ctx.font = '11px ui-monospace, Consolas, monospace'; ctx.fillStyle = css('--fg'); ctx.textAlign = 'left';
    ctx.fillText('Aerodinámica', 6, 12);
    const tot = veh.downF + veh.downR;
    const bars = [
      ['Carga del.', veh.downF, 8000, '#4e9fff', 'N'],
      ['Carga tras.', veh.downR, 10000, '#ff6b6b', 'N'],
      ['Drag', veh.drag, 5000, '#94a3b8', 'N'],
      ['Altura del.', veh.rhF * 1000, 50, veh.rhF < 0.003 ? '#ff4d4d' : '#22d3ee', 'mm'],
      ['Altura tras.', veh.rhR * 1000, 90, '#22d3ee', 'mm'],
    ];
    ctx.font = '10px ui-monospace, Consolas, monospace';
    const L = 72, R = w - 50, rowH = Math.max(13, Math.min(17, (h - 52) / bars.length));
    bars.forEach(([lbl, v, max, col, u], i) => {
      const y = 20 + i * rowH;
      ctx.fillStyle = css('--muted'); ctx.textAlign = 'left'; ctx.fillText(lbl, 6, y + 9);
      ctx.fillStyle = '#20262e'; ctx.fillRect(L, y, R - L, 10);
      ctx.fillStyle = col; ctx.fillRect(L, y, (R - L) * Math.max(0, Math.min(1, v / max)), 10);
      ctx.fillStyle = css('--fg'); ctx.textAlign = 'right'; ctx.fillText(`${v.toFixed(0)}${u === 'mm' ? ' mm' : ''}`, w - 4, y + 9);
    });
    const y = 20 + bars.length * rowH + 8;
    ctx.textAlign = 'left'; ctx.fillStyle = css('--fg');
    ctx.fillText(`Balance ${tot > 100 ? (veh.downF / tot * 100).toFixed(1) : (veh.aeroBalance * 100).toFixed(1)} % del · L/D ${(veh.clA / veh.cdA).toFixed(2)}`, 6, y);
    ctx.fillStyle = css('--muted');
    ctx.fillText(`ClA ${veh.clA.toFixed(2)} m² · CdA ${veh.cdA.toFixed(2)} m²`, 6, y + 13);
    if (veh.plankF > 0 || veh.plankR > 0) { ctx.fillStyle = '#ff4d4d'; ctx.fillText('¡TABLÓN EN CONTACTO!', 6, y + 26); }
  }
}
