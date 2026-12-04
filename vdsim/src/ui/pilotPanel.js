// Pestaña «Piloto»: ajustes del piloto automático curva a curva (gas en la salida, intensidad de frenada),
// mapa de curvas con su estado, efecto estimado de cada ajuste y coloreado de la trazada por zonas.
import { GAS, BRAKE, cornerSetting } from '../ai/driverPlan.js';
import { el, fmtLap, fmtDelta } from './dom.js';
import { infoIcon } from './tooltip.js';
import { setupCanvas } from './charts.js';

const TIP_GAS = 'Acelerador máximo que usa el piloto al salir de esta curva (desde el vértice hasta que la curva se abre). Menos gas: salida más lenta pero más suave para los neumáticos traseros.';
const TIP_BRAKE = 'Intensidad de la frenada antes de esta curva. 100 % es lo habitual del piloto; con menos frena antes y más suave, y por encima de 100 % apura más (puede bloquear ruedas).';
const TIP_ALL = 'Fija el mismo valor en todas las curvas a la vez. Después puedes retocar cada curva por separado.';

/** Estado visual de una curva según sus ajustes. */
export function cornerState(c) {
  const soft = c.gas < GAS.def || c.brake < BRAKE.def, hard = c.brake > BRAKE.def;
  if (soft && hard) return { key: 'mixed', label: 'Mixto', color: '#b48cff' };
  if (hard) return { key: 'hard', label: 'Más agresivo', color: '#f2a516' };
  if (soft) return { key: 'soft', label: 'Más suave', color: '#4e9fff' };
  return { key: 'def', label: 'Por defecto', color: '#8b98a8' };
}

/**
 * Colores de la trazada por zonas del piloto (RGB 0..1 por punto):
 * rojo = frenada (más claro si el freno es < 100 %, más intenso si > 100 %), verde = acelerando a fondo,
 * amarillo verdoso = salida con el gas limitado, gris = velocidad casi constante.
 */
export function zoneColors(line, profile, arrays) {
  const N = line.N, v = profile.v, out = new Float32Array(N * 3);
  const hsl = (h, s, l) => {
    const k = n => (n + h * 12) % 12, a = s * Math.min(l, 1 - l);
    const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0), f(8), f(4)];
  };
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N, dv = v[j] - v[i];
    const b = arrays ? arrays.brk[i] : 1, g = arrays ? arrays.gas[i] : 1;
    let c;
    if (dv < -0.02) c = b < 1 ? hsl(0.04, 0.85, 0.66) : b > 1 ? hsl(0.95, 0.9, 0.48) : hsl(0, 0.85, 0.52);
    else if (g < 1) c = hsl(0.12 + 0.2 * (g - 0.2) / 0.8, 0.85, 0.5);
    else if (dv > 0.02) c = hsl(0.33, 0.8, 0.48);
    else c = [0.78, 0.8, 0.84];
    out[3 * i] = c[0]; out[3 * i + 1] = c[1]; out[3 * i + 2] = c[2];
  }
  return out;
}

export class PilotPanel {
  /**
   * @param o.track
   * @param o.getAutopilot () => Autopilot (zonas, perfil y estimaciones con el plan actual)
   * @param o.getCorners   () => ajustes actuales { [nombre]: {gas, brake} }
   * @param o.onChange     (corners) => void
   * @param o.onFocus      (zone) => void   (centrar la vista 3D en la curva)
   * @param o.onColorMode  (bool) => void   (colorear la trazada por zonas)
   */
  constructor(root, o) {
    Object.assign(this, o);
    this.root = root;
    this.selected = null;
    this.rows = {};
    this.build();
  }

  build() {
    const r = this.root;
    r.innerHTML = '';
    this.summary = el('div', { class: 'setup-summary pilot-summary' });
    this.colorCb = el('input', { type: 'checkbox', id: 'pilotColor' });
    this.colorCb.addEventListener('change', () => this.onColorMode(this.colorCb.checked));
    this.map = el('canvas', { class: 'pilot-map', 'aria-label': 'Mapa de curvas: haz clic en una curva para seleccionarla' });
    this.map.addEventListener('click', e => this.pickOnMap(e));
    this.allGas = this.slider(GAS, GAS.def, 'Gas en todas las curvas');
    this.allBrake = this.slider(BRAKE, BRAKE.def, 'Freno en todas las curvas');
    const applyAll = () => {
      const g = +this.allGas.input.value, b = +this.allBrake.input.value, next = {};
      for (const z of this.zones()) next[z.name] = { gas: g, brake: b };
      this.onChange(next);
    };
    this.allGas.input.addEventListener('change', applyAll);
    this.allBrake.input.addEventListener('change', applyAll);
    this.list = el('div', { class: 'corner-list' });
    r.append(
      el('p', { class: 'muted small' }, 'Decide curva a curva cómo conduce el piloto automático: cuánto acelerador usa a la salida y con qué intensidad frena antes. Cada cambio recalcula su perfil de velocidad y se nota en la siguiente vuelta (compárala en la telemetría).'),
      this.summary,
      el('label', { class: 'check pilot-color', for: 'pilotColor' }, this.colorCb, 'Colorear la trazada por zonas del piloto',
        infoIcon('Rojo: frenada (más claro si frena suave, más intenso si apura). Verde: acelerando a fondo. Amarillo: salida con el gas limitado. Gris: velocidad casi constante.')),
      this.map,
      el('div', { class: 'corner-all' },
        el('div', { class: 'corner-all-head' }, el('b', {}, 'Todas las curvas'), infoIcon(TIP_ALL),
          el('button', { class: 'btn sm ghost', onclick: () => this.onChange({}) }, 'Restablecer todo')),
        el('div', { class: 'corner-ctrls' }, this.ctrlLabel('Gas', TIP_GAS), this.allGas.wrap, this.ctrlLabel('Freno', TIP_BRAKE), this.allBrake.wrap)),
      this.list,
      el('p', { class: 'muted small' }, 'Δt: efecto estimado de cada ajuste por separado con el modelo cuasi-estático (rápido, sin simular). El tiempo real lo da la vuelta simulada a 1 kHz.'));
  }

  ctrlLabel(text, tip) { return el('span', { class: 'lbl-info' }, el('span', {}, text), infoIcon(tip, '', text)); }

  slider(range, value, aria) {
    const input = el('input', { type: 'range', min: range.min, max: range.max, step: range.step, value, 'aria-label': aria });
    const val = el('span', { class: 'val mono' }, value + ' %');
    input.addEventListener('input', () => { val.textContent = input.value + ' %'; });
    return { input, val, wrap: el('span', { class: 'corner-slider' }, input, val) };
  }

  zones() { const ap = this.getAutopilot(); return (ap && ap.zones) || []; }

  /** Reconstruye la lista y las estimaciones (tras cambiar plan, setup o trazada). */
  refresh() {
    const ap = this.getAutopilot();
    const zones = this.zones();
    const corners = this.getCorners() || {};
    const est = ap ? ap.estimates() : [];
    const byName = Object.fromEntries(est.map(e => [e.name, e]));
    const base = ap.planned.base.time, cur = ap.planned.profile.time, nMod = Object.keys(corners).length;
    this.summary.innerHTML =
      `<div><span>Vuelta est. sin ajustes</span><b class="mono">${fmtLap(base)}</b></div>` +
      `<div><span>Con tus ajustes</span><b class="mono">${fmtLap(cur)} (${fmtDelta(cur - base, 2)})</b></div>` +
      `<div><span>Curvas modificadas</span><b class="mono">${nMod} de ${zones.length}</b></div>`;
    this.list.innerHTML = '';
    this.rows = {};
    for (const z of zones) {
      const c = cornerSetting({ corners }, z.name);
      const st = cornerState(c);
      const e = byName[z.name];
      const gas = this.slider(GAS, c.gas, `Gas en ${z.name}`), brk = this.slider(BRAKE, c.brake, `Freno en ${z.name}`);
      const commit = () => {
        const next = { ...corners, [z.name]: { gas: +gas.input.value, brake: +brk.input.value } };
        this.selected = z.name;
        this.onChange(next);
      };
      gas.input.addEventListener('change', commit);
      brk.input.addEventListener('change', commit);
      const dt = e ? e.dt : 0;
      const row = el('div', { class: 'corner-row' + (this.selected === z.name ? ' sel' : ''), style: { borderLeftColor: st.color } },
        el('div', { class: 'corner-head' },
          el('button', { class: 'corner-name', title: 'Ver la curva en la vista 3D', onclick: () => { this.select(z.name); this.onFocus(z); } }, z.name),
          el('span', { class: 'muted small mono' }, `R ${z.radius.toFixed(0)} m · ${(z.vApex * 3.6).toFixed(0)} km/h`),
          el('span', { class: 'spacer' }),
          el('span', { class: 'chip', style: { color: st.color } }, st.label),
          el('span', { class: 'chip mono ' + (dt < -0.0005 ? 'good' : dt > 0.0005 ? 'bad' : ''), title: 'Efecto estimado en la vuelta' }, Math.abs(dt) < 0.0005 ? '±0.000' : fmtDelta(dt))),
        el('div', { class: 'corner-ctrls' }, this.ctrlLabel('Gas', TIP_GAS), gas.wrap, this.ctrlLabel('Freno', TIP_BRAKE), brk.wrap));
      this.rows[z.name] = row;
      this.list.append(row);
    }
    this.drawMap();
  }

  select(name) {
    this.selected = name;
    for (const [n, r] of Object.entries(this.rows)) r.classList.toggle('sel', n === name);
    const row = this.rows[name];
    if (row) row.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    this.drawMap();
  }

  /** Mapa del circuito con un marcador por curva coloreado según su estado. */
  drawMap() {
    const cv = this.map;
    if (!cv.clientWidth) return;
    const { ctx, w, h } = setupCanvas(cv);
    const t = this.track, ap = this.getAutopilot(), line = ap.line;
    let minx = Infinity, maxx = -Infinity, miny = Infinity, maxy = -Infinity;
    for (let i = 0; i < t.N; i++) { minx = Math.min(minx, t.x[i]); maxx = Math.max(maxx, t.x[i]); miny = Math.min(miny, t.y[i]); maxy = Math.max(maxy, t.y[i]); }
    const s = Math.min((w - 40) / (maxx - minx), (h - 24) / (maxy - miny));
    const ox = (w - s * (maxx - minx)) / 2, oy = (h - s * (maxy - miny)) / 2;
    const P = (x, y) => [ox + (x - minx) * s, h - oy - (y - miny) * s];
    this.mapP = P;
    ctx.fillStyle = '#0b0f14'; ctx.fillRect(0, 0, w, h);
    ctx.lineWidth = 6; ctx.strokeStyle = '#232c38'; ctx.beginPath();
    for (let i = 0; i <= t.N; i += 2) { const [x, y] = P(t.x[i % t.N], t.y[i % t.N]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
    ctx.closePath(); ctx.stroke();
    const corners = this.getCorners() || {};
    this.markers = [];
    ctx.font = '600 10px ui-monospace, Consolas, monospace';
    for (const z of this.zones()) {
      // zona de frenada y de tracción sobre el mapa
      const drawSpan = (a, b, col) => {
        ctx.strokeStyle = col; ctx.lineWidth = 3; ctx.beginPath();
        const len = ((b - a) % line.N + line.N) % line.N;
        for (let k = 0; k <= len; k += 2) { const i = (a + k) % line.N; const [x, y] = P(line.x[i], line.y[i]); k ? ctx.lineTo(x, y) : ctx.moveTo(x, y); }
        ctx.stroke();
      };
      const c = cornerSetting({ corners }, z.name), st = cornerState(c);
      drawSpan(z.iBrake, z.iApex, c.brake === 100 ? '#7a2a2a' : c.brake < 100 ? '#e0866a' : '#ff2d6e');
      drawSpan(z.iApex, z.iExitEnd, c.gas === 100 ? '#1f5a3a' : '#c8c23a');
      const [x, y] = P(line.x[z.iApex], line.y[z.iApex]);
      const sel = this.selected === z.name;
      ctx.fillStyle = st.color; ctx.beginPath(); ctx.arc(x, y, sel ? 6 : 4.5, 0, 7); ctx.fill();
      if (sel) { ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.5; ctx.stroke(); }
      const label = z.name.split(' ')[0];
      // etiqueta hacia fuera de la curva
      const dirx = -Math.sign(z.kappa) * line.ny[z.iApex], diry = -Math.sign(z.kappa) * line.nx[z.iApex];
      const lx = x + dirx * 13, ly = y - diry * 13;
      ctx.fillStyle = sel ? '#ffffff' : '#c9d4e0'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(label, lx, ly);
      this.markers.push({ x, y, name: z.name, z });
    }
  }

  pickOnMap(e) {
    if (!this.markers) return;
    const r = this.map.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let best = null, bd = 22 * 22;
    for (const m of this.markers) { const d = (m.x - mx) ** 2 + (m.y - my) ** 2; if (d < bd) { bd = d; best = m; } }
    if (best) { this.select(best.name); this.onFocus(best.z); }
  }
}
