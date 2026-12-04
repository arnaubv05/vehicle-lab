// Panel «Ala 3D»: red de vórtices con efecto suelo, planta, carga en envergadura y curva CL(h).
import { el, fmt } from './dom.js';
import { control } from './panels.js';
import { solveVLM } from '../analysis/vlm.js';
import { LineChart, css, setupCanvas } from './charts.js';
import { alpha0 } from '../geometry/naca.js';
import { buildWing, saveWing, loadKit, endplateFactor } from '../../../shared/aerokit.js';
import { frontWingClA, rearWingClA } from '../../../vdsim/src/physics/aero.js';

// Exportación a VD-Sim («del túnel a la pista»)
const XSPECS = [
  { key: 'role', label: 'Montarlo como', type: 'select', string: true, options: [['front', 'Alerón delantero (con efecto suelo)'], ['rear', 'Alerón trasero']],
    tip: 'Qué alerón del monoplaza de VD-Sim sustituye. El delantero va cerca del suelo y su carga cambia con la altura del morro; el trasero va alto y no nota el suelo.' },
  { key: 'hEP', label: 'Placas laterales (altura)', type: 'range', min: 0, max: 0.5, step: 0.01, unit: 'm', digits: 2,
    tip: 'Las placas de los extremos frenan el escape de aire por las puntas y reducen la resistencia inducida. Se aplica la corrección empírica clásica: la resistencia inducida se divide por (1 + 1,9·h/b). La red de vórtices por sí sola no las tiene.' },
  { key: 'cd0', label: 'Resistencia de perfil c_d0', type: 'range', min: 0.005, max: 0.08, step: 0.001, digits: 3,
    tip: 'El rozamiento y la resistencia de forma del perfil, que la red de vórtices no calcula (no tiene viscosidad). Valores típicos: 0,01–0,02 un perfil poco cargado; 0,02–0,04 uno muy curvado o con mucho ángulo.' },
];
const WING_PRESETS = {
  front: { p: { planform: 'rect', span: 1.6, chord: 0.45, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.085 }, x: { role: 'front', hEP: 0.15, cd0: 0.025 } },
  rear: { p: { planform: 'rect', span: 1.0, chord: 0.6, sweep: 0, twist: 0, naca: '9412', alpha: 10, inverted: true, groundOn: false, height: 0.3 }, x: { role: 'rear', hEP: 0.3, cd0: 0.03 } },
};

const DEG = Math.PI / 180;

const SPECS = [
  { key: 'planform', label: 'Planta', type: 'select', string: true, options: [['rect', 'Rectangular'], ['taper', 'Trapezoidal'], ['elliptic', 'Elíptica']],
    tip: 'Forma del ala vista desde arriba. La elíptica reparte la carga de la forma más eficiente (menos resistencia inducida); la rectangular es la más sencilla de fabricar.' },
  { key: 'span', label: 'Envergadura b', type: 'range', min: 0.2, max: 12, step: 0.05, unit: 'm', digits: 2,
    tip: 'Ancho del ala de punta a punta. Un ala más ancha pierde menos fuerza por las puntas y es más eficiente.' },
  { key: 'chord', label: 'Cuerda en la raíz', type: 'range', min: 0.05, max: 2, step: 0.01, unit: 'm', digits: 2,
    tip: 'Longitud del perfil en el centro del ala (de delante a atrás). Más cuerda = más superficie y más fuerza.' },
  { key: 'taper', label: 'Estrechamiento λ', type: 'range', min: 0.2, max: 1, step: 0.05, digits: 2, show: p => p.planform === 'taper',
    tip: 'Cuánto se estrecha el ala hacia las puntas (1 = igual de ancha; 0,4 = la punta mide el 40 % de la raíz). Bien elegido, se acerca a la eficiencia de la elíptica.' },
  { key: 'sweep', label: 'Flecha (c/4)', type: 'range', min: -30, max: 45, step: 1, unit: '°',
    tip: 'Inclinación del ala hacia atrás vista desde arriba. Retrasa los efectos de la velocidad en aviones rápidos, pero reduce un poco la fuerza a baja velocidad.' },
  { key: 'twist', label: 'Torsión en la punta', type: 'range', min: -8, max: 4, step: 0.5, unit: '°', hint: 'Negativa = washout (la punta entra en pérdida después)',
    tip: 'Giro de las puntas respecto al centro. Negativa: las puntas trabajan con menos ángulo, así se despegan después que el centro y el ala es más segura.' },
  { key: 'naca', label: 'Perfil (línea media NACA)', type: 'text', validate: v => /^\d{4}$/.test(v),
    tip: 'Perfil del ala (código NACA de 4 dígitos). Aquí solo cuenta su curvatura: el método no tiene en cuenta el grosor ni la viscosidad.' },
  { key: 'alpha', label: 'Ángulo de ataque α', type: 'range', min: -8, max: 16, step: 0.5, unit: '°',
    tip: 'Inclinación del ala respecto al aire. Más ángulo = más fuerza. Este método no predice la pérdida: a ángulos altos el resultado es optimista.' },
  { key: 'inverted', label: 'Invertida (carga hacia abajo)', type: 'check',
    tip: 'Da la vuelta al ala para que empuje hacia abajo, como un alerón de coche.' },
  { key: 'groundOn', label: 'Efecto suelo', type: 'check',
    tip: 'Añade el suelo. Cerca de él, los torbellinos de las puntas se debilitan y el ala da más fuerza con menos resistencia inducida.' },
  { key: 'height', label: 'Altura sobre el suelo h', type: 'range', min: 0.02, max: 2, step: 0.005, unit: 'm', digits: 3, show: p => p.groundOn,
    tip: 'Distancia del ala al suelo. Cuanto más cerca, más fuerte el efecto suelo.' },
];

export class VLMPanel {
  constructor(root, app) {
    this.root = root; this.app = app;
    this.p = { planform: 'rect', span: 1.0, chord: 0.3, taper: 0.6, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.08 };
    this.x = { role: 'front', hEP: 0.15, cd0: 0.025 };     // opciones de exportación a VD-Sim
    this.render();
  }

  render() {
    const r = this.root;
    r.innerHTML = '';
    r.append(el('p', { class: 'muted small' }, 'Método de red de vórtices (VLM): cada panel lleva un vórtice en herradura; la condición de no penetración en la línea media del perfil fija las circulaciones. El suelo se modela con vórtices imagen. Flujo potencial: no hay viscosidad ni pérdida, así que muy cerca del suelo (h/c < 0.1) sobrestima la carga.'));
    const box = el('div');
    for (const s of SPECS) {
      if (s.show && !s.show(this.p)) continue;
      box.append(control(s, this.p[s.key], (k, v) => { this.p[k] = v; if (SPECS.some(q => q.show && q.key !== k)) this.render(); else this.solve(); }));
    }
    r.append(box,
      el('div', { class: 'row gap wrap' },
        el('button', { class: 'btn sm', onclick: () => this.fromCase() }, 'Usar perfil y α del caso 2D'),
        el('button', { class: 'btn sm', onclick: () => { Object.assign(this.p, { planform: 'rect', span: 1.0, chord: 0.3, sweep: 0, twist: 0, naca: '6412', alpha: 6, inverted: true, groundOn: true, height: 0.08 }); this.render(); } }, 'Alerón delantero tipo'),
        el('button', { class: 'btn sm', onclick: () => { Object.assign(this.p, { planform: 'taper', span: 10, chord: 1.6, taper: 0.45, sweep: 5, twist: -3, naca: '2412', alpha: 4, inverted: false, groundOn: false }); this.render(); } }, 'Ala de avioneta')));
    this.out = el('div', { class: 'info' });
    this.cvPlan = el('canvas', { class: 'vlm-canvas', 'aria-label': 'Planta y circulación' });
    this.cvLoad = el('canvas', { class: 'vlm-canvas tall', 'aria-label': 'Carga en envergadura' });
    this.cvH = el('canvas', { class: 'vlm-canvas tall', 'aria-label': 'CL frente a altura' });
    r.append(this.out, el('h3', {}, 'Planta (color = circulación)'), this.cvPlan, el('h3', {}, 'Carga a lo largo de la envergadura'), this.cvLoad);
    if (this.p.groundOn) r.append(el('h3', {}, 'Efecto suelo: CL frente a h/c'), this.cvH);
    // del túnel a la pista
    const xbox = el('div');
    for (const s of XSPECS) xbox.append(control(s, this.x[s.key], (k, v) => { this.x[k] = v; this.renderExport(); }));
    this.exportOut = el('div', { class: 'info' });
    this.exportMsg = el('p', { class: 'small' });
    r.append(el('h3', {}, 'Del túnel a la pista: enviar a VD-Sim'),
      el('p', { class: 'muted small' }, 'Convierte este ala en un alerón para el monoplaza de VD-Sim: se envía su carga y su resistencia (y, en el delantero, cómo cambian con la altura al suelo). En VD-Sim se monta desde Setup → «Alerones de AeroLab».'),
      el('div', { class: 'row gap wrap' },
        el('button', { class: 'btn sm', onclick: () => this.applyPreset('front') }, 'Delantero tipo fórmula'),
        el('button', { class: 'btn sm', onclick: () => this.applyPreset('rear') }, 'Trasero de un elemento')),
      xbox, this.exportOut,
      el('div', { class: 'row gap wrap' },
        el('button', { class: 'btn primary', onclick: () => this.send() }, 'Enviar a VD-Sim'),
        el('a', { class: 'btn ghost', href: '../vdsim/index.html' }, 'Abrir VD-Sim →')),
      this.exportMsg);
    this.loadChart = new LineChart(this.cvLoad, { xLabel: '2y/b', yLabel: 'c·cl / c̄' });
    this.hChart = new LineChart(this.cvH, { xLabel: 'h/c', yLabel: '|CL|' });
    this.solve();
  }

  applyPreset(k) {
    Object.assign(this.p, WING_PRESETS[k].p); Object.assign(this.x, WING_PRESETS[k].x);
    this.render();
  }

  /** Vista previa de lo que se enviaría (punto de diseño y, en el delantero, ±10 mm de altura). */
  renderExport() {
    if (!this.exportOut || !this.res) return;
    const p = this.p, x = this.x, front = x.role === 'front', ground = front && p.groundOn;
    const kEP = endplateFactor(x.hEP, p.span);
    const at = h => { const r = h === undefined ? this.res : solveVLM(this.opts({ height: h })); return { clA: -r.CL * r.S, cdA: (r.CDi / kEP + x.cd0) * r.S }; };
    const d = ground ? at(p.height) : at(null);
    const ref = front ? frontWingClA(6) : rearWingClA(7), refCd = front ? 0.03 + 0.05 * ref * ref : 0.10 + 0.13 * ref * ref;
    const warn = [];
    if (!p.inverted) warn.push('El ala no está invertida: empujaría el coche hacia arriba (C_L A negativo).');
    if (p.alpha > 10) warn.push('Por encima de unos 10° un perfil de un solo elemento entra en pérdida; la red de vórtices no lo ve y la carga sería optimista.');
    if (front && !p.groundOn) warn.push('Sin efecto suelo: la carga no cambiará con la altura del coche (la del alerón de serie sí).');
    if (!front && p.groundOn) warn.push('El alerón trasero va lejos del suelo: se exporta sin efecto suelo.');
    if (ground && (p.height < 0.04 || p.height > 0.2)) warn.push('La altura de diseño de un alerón delantero suele estar entre 5 y 15 cm (con el coche a 30 mm delante).');
    let sens = '';
    if (ground) { const lo = at(Math.max(0.01, p.height - 0.01)), hi = at(p.height + 0.01); sens = `<span>Si el morro baja / sube 10 mm</span><span>C<sub>L</sub>A ${fmt(lo.clA, 3)} / ${fmt(hi.clA, 3)} m²</span>`; }
    this.exportOut.innerHTML = `<div class="kv">
      <span>C<sub>L</sub>A (carga) en el diseño</span><span>${fmt(d.clA, 3)} m²</span>
      <span>C<sub>D</sub>A (resistencia)</span><span>${fmt(d.cdA, 3)} m²</span>
      ${sens}
      <span>Alerón ${front ? 'delantero' : 'trasero'} de serie de VD-Sim</span><span>${fmt(ref, 3)} · ${fmt(refCd, 3)} m²</span>
      </div>${warn.length ? `<p class="warn small">⚠ ${warn.join('<br>⚠ ')}</p>` : ''}
      ${!front ? '<p class="muted small">El trasero de serie de VD-Sim equivale a un alerón de varios elementos (como los de un monoplaza de fórmula); con un solo elemento la red de vórtices no llega a tanta carga sin entrar en pérdida.</p>' : ''}`;
  }

  send() {
    const w = buildWing(solveVLM, this.p, { role: this.x.role, cd0: this.x.cd0, hEP: this.x.hEP });
    const ok = saveWing(w);
    const k = loadKit();
    this.exportMsg.innerHTML = ok
      ? `✓ Enviado «${w.name}» como alerón ${w.role === 'front' ? 'delantero' : 'trasero'}. En VD-Sim: Setup → «Alerones de AeroLab» → «Montar en el coche».${k.front && k.rear ? ' (Ya hay un delantero y un trasero enviados.)' : ''}`
      : '⚠ El navegador no deja guardar datos (modo privado o almacenamiento bloqueado): no se ha podido enviar.';
    return w;
  }

  fromCase() {
    const c = this.app.state;
    const p = c.params;
    if (p.naca) this.p.naca = p.naca;
    if (Number.isFinite(p.alpha)) this.p.alpha = p.alpha;
    if (p.inverted !== undefined) this.p.inverted = p.inverted;
    if (p.ground && p.ground !== 'none') { this.p.groundOn = true; this.p.height = +(p.hc * this.p.chord).toFixed(3); } else if (p.ground === 'none') this.p.groundOn = false;
    this.render();
  }

  opts(extra = {}) {
    const p = this.p;
    return { span: p.span, chord: p.chord, taper: p.taper, planform: p.planform, sweep: p.sweep, twist: p.twist, naca: p.naca, alpha: p.alpha, inverted: p.inverted,
      height: p.groundOn ? p.height + 0 : null, nSpan: 36, nChord: 5, ...extra };
  }

  solve() {
    let r;
    try { r = solveVLM(this.opts()); } catch (e) { this.out.textContent = String(e.message || e); return; }
    this.res = r;
    const p = this.p;
    const q = 0.5 * 1.204 * this.app.state.flow.U ** 2;
    const ai = r.CL / (Math.PI * r.e * r.AR);
    const a0 = alpha0(p.naca);
    const cl2d = (p.inverted ? -1 : 1) * 2 * Math.PI * (p.alpha * DEG - a0);
    const meas = this.app.currentSummary ? this.app.currentSummary() : null;
    const same2D = meas && this.app.state.params.naca === p.naca && this.app.state.params.alpha === p.alpha && Number.isFinite(meas.cl) && this.app.state.kind === 'airfoil';
    this.out.innerHTML = `<div class="kv">
      <span>CL</span><span>${fmt(r.CL)}</span>
      <span>CDi (inducida)</span><span>${fmt(r.CDi, 4)}</span>
      <span>Eficiencia de Oswald e${p.groundOn ? ' (efectiva: el suelo la sube por encima de 1)' : ''}</span><span>${fmt(r.e)}</span>
      <span>Alargamiento AR = b²/S</span><span>${fmt(r.AR, 2)}</span>
      <span>Superficie S</span><span>${fmt(r.S, 3)} m²</span>
      <span>Fuerza a ${this.app.state.flow.U} m/s</span><span>${fmt(r.CL * q * r.S, 0)} N</span>
      <span>Resistencia inducida</span><span>${fmt(r.CDi * q * r.S, 1)} N</span>
      <span>Ángulo inducido α<sub>i</sub> ≈ CL/(π e AR)</span><span>${fmt(ai / DEG, 2)}°</span>
      </div>
      <p>El perfil en 2D (teoría de perfil delgado) daría Cl = ${fmt(cl2d)}; el ala finita da ${fmt(r.CL)} (${fmt(100 * r.CL / cl2d, 0)} %).
      Los torbellinos de punta inducen una corriente ${p.inverted ? 'ascendente' : 'descendente'} (downwash) que reduce el ángulo efectivo en ≈ ${fmt(ai / DEG, 2)}°.
      ${p.groundOn ? `A h/c = ${fmt(p.height / p.chord, 2)} las imágenes de los torbellinos contrarrestan ese downwash: más carga y menos resistencia inducida.` : ''}
      ${same2D ? `<br>El CFD 2D de este mismo perfil y α (a Re simulado) mide Cl = ${fmt(meas.cl)}.` : ''}</p>`;
    this.drawPlan(r);
    this.renderExport();
    const cbar = r.S / r.span;
    this.loadChart.set([
      { x: r.strips.map(s => 2 * s.y / r.span), y: r.strips.map(s => s.ccl / cbar), color: css('--accent'), label: 'VLM' },
      { x: r.strips.map(s => 2 * s.y / r.span), y: r.strips.map(s => s.ell / cbar), color: css('--fg-3'), dash: true, label: 'elíptica, mismo CL' },
    ]);
    if (p.groundOn) {
      const hs = [0.05, 0.08, 0.12, 0.17, 0.25, 0.35, 0.5, 0.7, 1.0, 1.5, 2.2, 3.0];
      const pts = hs.map(h => solveVLM(this.opts({ height: h * p.chord, nSpan: 24, nChord: 4 })));
      const free = solveVLM(this.opts({ height: null, nSpan: 24, nChord: 4 }));
      this.hChart.set([
        { x: hs, y: pts.map(s => Math.abs(s.CL)), color: css('--accent-2'), label: 'con suelo', points: true },
        { x: [hs[0], hs[hs.length - 1]], y: [Math.abs(free.CL), Math.abs(free.CL)], color: css('--fg-3'), dash: true, label: 'sin suelo' },
      ], { marks: [{ x: p.height / p.chord, label: 'actual', color: css('--fg-2') }] });
    }
  }

  drawPlan(r) {
    const { ctx, w, h } = setupCanvas(this.cvPlan);
    ctx.clearRect(0, 0, w, h);
    let xmin = Infinity, xmax = -Infinity;
    for (const p of r.panels) { xmin = Math.min(xmin, p.A[0], p.B[0]); xmax = Math.max(xmax, p.A[0], p.B[0], p.P[0]); }
    xmax += r.panels.reduce((a, p) => Math.max(a, p.c), 0) * 0.3;
    const sc = Math.min((w - 20) / r.span, (h - 20) / Math.max(1e-6, xmax - xmin));
    const X = y => w / 2 + y * sc, Y = x => 10 + (x - xmin) * sc;
    const gmax = Math.max(...r.G.map(Math.abs)) || 1;
    // paneles: se reconstruyen a partir de los puntos de la herradura
    const nC = Math.max(...r.panels.map(p => p.j)) + 1;
    for (const p of r.panels) {
      const t = Math.abs(r.G[r.panels.indexOf(p)]) / gmax;
      const c = p.c;
      const dx = c / nC;
      const x0a = p.A[0] - 0.25 * dx, x0b = p.B[0] - 0.25 * dx;
      ctx.fillStyle = `hsl(${210 - 180 * t}, 70%, ${25 + 30 * t}%)`;
      ctx.beginPath();
      ctx.moveTo(X(p.A[1]), Y(x0a)); ctx.lineTo(X(p.B[1]), Y(x0b)); ctx.lineTo(X(p.B[1]), Y(x0b + dx)); ctx.lineTo(X(p.A[1]), Y(x0a + dx)); ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = css('--fg-2'); ctx.lineWidth = 0.6;
    ctx.beginPath(); ctx.moveTo(10, h - 8); ctx.lineTo(w - 10, h - 8); ctx.stroke();
    ctx.fillStyle = css('--fg-2'); ctx.font = '11px ' + css('--font'); ctx.textAlign = 'center';
    ctx.fillText(`b = ${r.span.toFixed(2)} m · flujo ↓`, w / 2, h - 11);
  }
}
