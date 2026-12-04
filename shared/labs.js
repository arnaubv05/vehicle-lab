// Motor de prácticas guiadas (compartido por VD-Sim y AeroLab).
// Método «predecir → observar → explicar»: el alumno se compromete con una predicción, realiza tareas que se
// comprueban solas con la simulación, mide, responde preguntas corregidas automáticamente y compara lo que
// predijo con lo que midió. Al final se genera un informe para entregar (copiar o descargar).
//
// Una práctica: { id, title, level, minutes, goal, theory, teacher, steps: [...] }
// Pasos (type):
//   info       { text }
//   predict    { key, question, options: [..], answer?: índice | (ctx) => índice }
//   task       { text, check(api, ctx) → bool | {ok, msg}, record?(api, ctx), hint? }   (se comprueba cada ~0,5 s)
//   question   { key, text, kind: 'number' | 'choice', answer(ctx) | número, tol (relativa), tolAbs, unit, options, explain }
//   conclusion { text(ctx) }
// Cualquier paso admite además  actions: [{label, run(api, ctx) → mensaje?, slow?}]  y  controls: [{label, min, max, step, unit, get(api), set(api, v)} | {label, options, get, set}].
// ctx = { data: {clave: {label, value, unit}}, pred: {}, ans: {}, k: {} (internos), t0 } — se guarda en el navegador (localStorage).

const STORE = 'labs.v1.';
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const nf = (v, d = 2) => (typeof v === 'number' && Number.isFinite(v) ? v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d }) : String(v ?? '—'));
/** Decimales según el tamaño del número (2849 N, 39,0 m/s², 3,97 g, 0,110, 0,0228). */
const smart = v => (typeof v !== 'number' || !Number.isFinite(v) ? String(v ?? '—') : nf(v, Math.abs(v) >= 100 ? 0 : Math.abs(v) >= 10 ? 1 : Math.abs(v) >= 1 ? 2 : Math.abs(v) >= 0.1 ? 3 : 4));
const resolve = (v, ctx, api) => (typeof v === 'function' ? v(ctx, api) : v);

/** Guarda una medida en el contexto (para los textos, la conclusión y el informe). */
export function rec(ctx, key, label, value, unit = '', digits = 2) { ctx.data[key] = { label, value, unit, digits }; return value; }
export const val = (ctx, key) => (ctx.data[key] ? ctx.data[key].value : NaN);

/** Corrige una respuesta numérica. */
export function gradeNumber(given, expected, { tol = 0.1, tolAbs = 0 } = {}) {
  if (!Number.isFinite(given) || !Number.isFinite(expected)) return false;
  return Math.abs(given - expected) <= Math.max(Math.abs(expected) * tol, tolAbs);
}

/** Lógica de una práctica (sin interfaz): avanzar, comprobar, responder, informe. Se prueba en Node. */
export class LabRun {
  constructor(lab, api, saved = null) {
    this.lab = lab; this.api = api;
    this.i = saved ? saved.i : 0;
    this.ctx = saved ? saved.ctx : { data: {}, pred: {}, ans: {}, k: {}, t0: Date.now(), stepT: Date.now() };
    this.ctx.k ||= {};           // valores internos que no se muestran (ids de vuelta, setups de referencia…)
    this.done = saved ? !!saved.done : false;
    this.status = null;
  }
  get step() { return this.lab.steps[this.i]; }
  serialize() { return { i: this.i, ctx: this.ctx, done: this.done }; }

  /** ¿Se puede pasar al siguiente paso? */
  canNext() {
    const s = this.step;
    if (!s) return false;
    if (s.type === 'predict') return this.ctx.pred[s.key] != null;
    if (s.type === 'task') return !!(this.status && this.status.ok);
    if (s.type === 'question') return this.ctx.ans[s.key] != null;
    return true;
  }

  /** Comprobación periódica de las tareas. */
  tick() {
    const s = this.step;
    if (!s || s.type !== 'task' || (this.status && this.status.ok)) return this.status;
    let r;
    try { r = s.check(this.api, this.ctx); } catch (e) { r = { ok: false, msg: 'Error al comprobar: ' + (e.message || e) }; }
    this.status = typeof r === 'object' && r ? r : { ok: !!r };
    if (this.status.ok && s.record) { try { s.record(this.api, this.ctx); } catch (e) { this.status = { ok: false, msg: 'No se pudo medir: ' + (e.message || e) }; } }
    return this.status;
  }

  predict(k) { const s = this.step; if (s && s.type === 'predict') this.ctx.pred[s.key] = k; }

  answer(raw) {
    const s = this.step;
    if (!s || s.type !== 'question') return null;
    const exp = resolve(s.answer, this.ctx, this.api);
    let ok;
    if (s.kind === 'choice') ok = +raw === exp;
    else ok = gradeNumber(+String(raw).replace(',', '.'), exp, s);
    this.ctx.ans[s.key] = { given: s.kind === 'choice' ? +raw : +String(raw).replace(',', '.'), expected: exp, ok };
    return this.ctx.ans[s.key];
  }

  next() {
    if (!this.canNext()) return false;
    if (this.i < this.lab.steps.length - 1) { this.i++; this.status = null; this.ctx.stepT = Date.now(); }
    else this.done = true;
    return true;
  }
  back() { if (this.i > 0) { this.i--; this.status = null; this.ctx.stepT = Date.now(); } }

  progress() { return (this.i + (this.done ? 1 : 0)) / this.lab.steps.length; }

  /** Informe en texto (para entregar) y tabla de medidas en CSV. */
  report(student = '') {
    const L = this.lab, c = this.ctx, lines = [];
    lines.push(`PRÁCTICA: ${L.title}`, `Nivel: ${L.level} · Duración orientativa: ${L.minutes} min`, `Alumno/a: ${student || '—'}`, `Fecha: ${new Date().toLocaleString('es-ES')}`, '', `Objetivo: ${strip(L.goal)}`, '');
    const preds = L.steps.filter(s => s.type === 'predict');
    if (preds.length) {
      lines.push('PREDICCIONES');
      for (const s of preds) {
        const k = c.pred[s.key], a = resolve(s.answer, c, this.api);
        lines.push(`- ${strip(s.question)}`, `  Predicción: ${k != null ? s.options[k] : '—'}${Number.isInteger(a) ? ` · Resultado: ${s.options[a]} ${k === a ? '(acertada)' : '(no acertada)'}` : ''}`);
      }
      lines.push('');
    }
    const keys = Object.keys(c.data);
    if (keys.length) {
      lines.push('MEDIDAS');
      for (const k of keys) { const d = c.data[k]; lines.push(`- ${d.label}: ${nf(d.value, d.digits)} ${d.unit}`.trimEnd()); }
      lines.push('');
    }
    const qs = L.steps.filter(s => s.type === 'question');
    if (qs.length) {
      lines.push('PREGUNTAS');
      let good = 0;
      for (const s of qs) {
        const a = c.ans[s.key];
        if (a && a.ok) good++;
        const show = v => (s.kind === 'choice' ? (s.options[v] ?? '—') : `${smart(v)} ${s.unit || ''}`.trim());
        lines.push(`- ${strip(resolve(s.text, c, this.api))}`, `  Respuesta: ${a ? show(a.given) : '—'} · Esperada: ${a ? show(a.expected) : '—'} · ${a ? (a.ok ? 'correcta' : 'incorrecta') : 'sin responder'}`);
      }
      lines.push(`Puntuación: ${good}/${qs.length}`, '');
    }
    const concl = L.steps.find(s => s.type === 'conclusion');
    if (concl) lines.push('CONCLUSIÓN', strip(resolve(concl.text, c, this.api)), '');
    lines.push('Generado por el Laboratorio Virtual del Automóvil. Las cifras son de un modelo verificado con tests, no de un coche real.');
    const csv = 'medida;valor;unidad\n' + keys.map(k => `${c.data[k].label};${String(c.data[k].value).replace('.', ',')};${c.data[k].unit}`).join('\n');
    return { text: lines.join('\n'), csv };
  }
}

/**
 * Recorre una práctica como lo haría un alumno aplicado (para los tests): predice la opción 0, pulsa los botones
 * de cada tarea salvo los que abren editores (o aplica solve[paso]), responde con el valor esperado y avanza.
 * @returns {run, log}  log vacío = la práctica se completó sin tropiezos.
 */
export function autoplay(lab, api, solve = {}) {
  const run = new LabRun(lab, api), log = [];
  for (let guard = 0; guard < 60 && !run.done; guard++) {
    const s = run.step;
    try {
      if (s.type === 'predict') run.predict(0);
      else if (s.type === 'task') {
        if (solve[run.i]) solve[run.i](api, run.ctx);
        for (const a of [].concat(s.action || [], s.actions || [])) if (!/editor/i.test(a.label)) a.run(api, run.ctx);
        run.tick();
        if (!run.status.ok) { log.push(`paso ${run.i + 1} sin completar: ${run.status.msg}`); break; }
      } else if (s.type === 'question') {
        const exp = resolve(s.answer, run.ctx, api);
        if (!run.answer(String(exp)).ok) log.push(`paso ${run.i + 1}: la respuesta esperada (${exp}) no se corrige como buena`);
      }
      for (const k of ['text', 'explain', 'controls']) if (typeof s[k] === 'function') s[k](run.ctx, api);
    } catch (e) { log.push(`paso ${run.i + 1}: excepción ${e && e.message}`); break; }
    if (!run.next()) { log.push(`paso ${run.i + 1}: no deja avanzar`); break; }
  }
  return { run, log };
}

const strip = html => String(html ?? '').replace(/<br\s*\/?>|<\/p>\s*<p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/\s+\n/g, '\n').trim();

// ------------------------------------------------------------------ interfaz

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k === 'html') e.innerHTML = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}

export class LabsPanel {
  /**
   * @param root   contenedor (pestaña «Prácticas»)
   * @param o.labs lista de prácticas del módulo
   * @param o.api  adaptador del módulo (lo que las prácticas pueden leer y hacer)
   * @param o.module nombre del módulo (para el almacenamiento)
   */
  constructor(root, { labs, api, module }) {
    this.root = root; this.labs = labs; this.api = api; this.module = module;
    this.run = null; this.teacher = false;
    try { this.student = localStorage.getItem('labs.student') || ''; } catch { this.student = ''; }
    this.renderList();
  }

  load(id) { try { const t = localStorage.getItem(STORE + id); return t ? JSON.parse(t) : null; } catch { return null; } }
  save() { if (!this.run) return; try { localStorage.setItem(STORE + this.run.lab.id, JSON.stringify(this.run.serialize())); } catch { /* sin almacenamiento */ } }

  renderList() {
    this.run = null;
    const r = this.root;
    r.innerHTML = '';
    r.classList.add('labs');
    r.append(el('p', { class: 'labs-intro' }, 'Prácticas guiadas: cada una propone una predicción, unos pasos que se comprueban solos con la simulación, preguntas corregidas al momento y un informe final para entregar.'));
    for (const L of this.labs) {
      const s = this.load(L.id), pct = s ? Math.round(100 * ((s.i + (s.done ? 1 : 0)) / L.steps.length)) : 0;
      r.append(el('button', { class: 'lab-card', onclick: () => this.open(L.id) },
        el('span', { class: 'lab-card-head' }, el('b', {}, L.title), el('span', { class: 'lab-chip lvl-' + L.level.toLowerCase() }, L.level)),
        el('span', { class: 'lab-card-goal' }, strip(L.goal)),
        el('span', { class: 'lab-card-foot' }, `${L.minutes} min · ${L.steps.length} pasos`, s ? el('span', { class: 'lab-prog' }, s.done ? 'terminada ✓' : `${pct} % hecho`) : null)));
    }
    const tb = el('input', { type: 'checkbox', id: 'labsTeacher' + this.module });
    tb.checked = this.teacher;
    tb.addEventListener('change', () => { this.teacher = tb.checked; });
    r.append(el('label', { class: 'lab-teacher-toggle', for: 'labsTeacher' + this.module }, tb, ' Modo profesor (muestra la guía y las soluciones dentro de cada práctica)'));
  }

  open(id) {
    const L = this.labs.find(l => l.id === id);
    if (!L) return;
    this.run = new LabRun(L, this.api, this.load(id));
    this.render();
  }

  restart() {
    if (!this.run) return;
    try { localStorage.removeItem(STORE + this.run.lab.id); } catch { /* nada */ }
    this.open(this.run.lab.id);
  }

  /** Llamar cada ~0,5 s: comprueba la tarea actual y refresca si cambia. */
  tick() {
    if (!this.run || this.run.done) return;
    // los controles del paso siguen al estado real (por si se cambia desde otra pestaña)
    for (const c of this.ctrlEls || []) {
      if (document.activeElement === c.inp) continue;
      const v = c.q.get(this.api);
      if (String(v) !== c.inp.value) { c.inp.value = String(v); c.paint(v); }
    }
    const s = this.run.step;
    if (!s || s.type !== 'task') return;
    const wasOk = !!(this.run.status && this.run.status.ok);
    const before = JSON.stringify(this.run.status);
    this.run.tick();
    const st = this.run.status;
    if (JSON.stringify(st) === before) return;
    this.save();
    // solo se repinta todo al completarse la tarea; el progreso actualiza el aviso (no rompe un arrastre en curso)
    if (!!(st && st.ok) !== wasOk || !this.statusEl || !this.statusEl.isConnected) this.render();
    else this.paintStatus(st);
  }

  paintStatus(st) {
    const e = this.statusEl;
    e.className = 'lab-status ' + (st && st.ok ? 'ok' : 'wait');
    e.textContent = st && st.ok ? `✓ ${st.msg || 'Hecho'}` : `⏳ ${st && st.msg ? st.msg : 'Esperando…'}`;
  }

  /** Botón de acción de un paso (p. ej. «Preparar», «Vuelta instantánea»). */
  act(a, btn) {
    const go = () => {
      let m;
      try { m = a.run(this.api, this.run.ctx); } catch (e) { console.error(e); m = 'No se pudo: ' + (e.message || e); }
      this.flash = typeof m === 'string' ? m : '';
      this.run.tick();
      this.save();
      this.render();
    };
    if (a.slow) { btn.disabled = true; btn.textContent = 'Simulando…'; setTimeout(go, 30); } else go();
  }

  /** Control deslizante o desplegable para cambiar un parámetro sin salir de la práctica. */
  control(q) {
    const digits = q.digits ?? (q.step && q.step < 1 ? String(q.step).split('.')[1].length : 0);
    const v0 = q.get(this.api);
    const out = el('span', { class: 'mono lab-ctl-val' });
    const paint = v => { out.textContent = q.options ? '' : `${nf(+v, digits)}${q.unit ? ' ' + q.unit : ''}`; };
    let inp;
    if (q.options) {
      inp = el('select', { class: 'lab-in', 'aria-label': q.label }, ...q.options.map(([v, t]) => el('option', { value: v }, t)));
      inp.value = String(v0);
    } else {
      inp = el('input', { type: 'range', min: q.min, max: q.max, step: q.step, 'aria-label': q.label });
      inp.value = String(v0);
      inp.addEventListener('input', () => paint(inp.value));
    }
    paint(v0);
    inp.addEventListener('change', () => { q.set(this.api, q.options ? inp.value : +inp.value); this.tick(); });
    this.ctrlEls.push({ q, inp, paint });
    return el('label', { class: 'lab-ctl' }, el('span', {}, q.label), inp, out);
  }

  render() {
    const R = this.run, L = R.lab, c = R.ctx, api = this.api, r = this.root;
    r.innerHTML = '';
    r.append(el('div', { class: 'lab-top' },
      el('button', { class: 'lab-link', onclick: () => this.renderList() }, '← Todas las prácticas'),
      el('button', { class: 'lab-link', onclick: () => this.restart() }, 'Empezar de nuevo')));
    r.append(el('h3', { class: 'lab-title' }, L.title),
      el('div', { class: 'lab-meta' }, `${L.level} · ${L.minutes} min`),
      el('div', { class: 'lab-bar' }, el('i', { style: `width:${Math.round(100 * R.progress())}%` })));
    if (R.i === 0 && !R.done) r.append(el('div', { class: 'lab-goal', html: `<b>Objetivo.</b> ${L.goal}${L.theory ? `<div class="lab-theory">${L.theory}</div>` : ''}` }));
    if (this.teacher && L.teacher) r.append(el('div', { class: 'lab-teacher', html: `<b>Guía del profesor.</b> ${L.teacher}` }));
    if (R.done) { this.renderReport(r); return; }
    const s = R.step;
    const box = el('div', { class: 'lab-step lab-' + s.type });
    box.append(el('div', { class: 'lab-step-n' }, `Paso ${R.i + 1} de ${L.steps.length}`));
    this.ctrlEls = [];
    if (s.type === 'info') {
      box.append(el('div', { class: 'lab-text', html: resolve(s.text, c, api) }));
    } else if (s.type === 'predict') {
      box.append(el('div', { class: 'lab-q' }, el('b', {}, 'Predice antes de simular: '), s.question));
      s.options.forEach((o, k) => {
        const id = `lp_${L.id}_${R.i}_${k}`;
        const inp = el('input', { type: 'radio', name: `lp_${L.id}_${R.i}`, id });
        inp.checked = c.pred[s.key] === k;
        inp.addEventListener('change', () => { R.predict(k); this.save(); this.render(); });
        box.append(el('label', { class: 'lab-opt', for: id }, inp, ' ', o));
      });
      box.append(el('div', { class: 'lab-note' }, 'No hay respuesta incorrecta aquí: al final compararás tu predicción con lo que mida la simulación.'));
    } else if (s.type === 'task') {
      box.append(el('div', { class: 'lab-text', html: resolve(s.text, c, api) }));
      const st = R.status || R.tick();
      this.statusEl = el('div', { class: 'lab-status' });
      this.paintStatus(st);
      box.append(this.statusEl);
      if (s.hint) box.append(el('details', { class: 'lab-hint' }, el('summary', {}, 'Pista'), el('div', { html: resolve(s.hint, c, api) })));
    } else if (s.type === 'question') {
      box.append(el('div', { class: 'lab-q', html: resolve(s.text, c, api) }));
      const prev = c.ans[s.key];
      let input;
      if (s.kind === 'choice') {
        input = el('select', { class: 'lab-in', 'aria-label': 'Respuesta' }, el('option', { value: '' }, 'Elige…'), ...s.options.map((o, k) => el('option', { value: k }, o)));
        if (prev) input.value = String(prev.given);
      } else {
        input = el('input', { class: 'lab-in', type: 'text', inputmode: 'decimal', placeholder: 'Tu respuesta', 'aria-label': 'Respuesta numérica' });
        if (prev) input.value = String(prev.given).replace('.', ',');
      }
      const send = () => { if (input.value === '') return; R.answer(input.value); this.save(); this.render(); };
      input.addEventListener('keydown', e => { if (e.key === 'Enter') send(); });
      box.append(el('div', { class: 'lab-answer' }, input, s.unit ? el('span', { class: 'lab-unit' }, s.unit) : null, el('button', { class: 'lab-btn', onclick: send }, 'Comprobar')));
      if (prev) {
        const show = v => (s.kind === 'choice' ? s.options[v] : `${smart(v)} ${s.unit || ''}`);
        box.append(el('div', { class: 'lab-feedback ' + (prev.ok ? 'ok' : 'ko'), html: `${prev.ok ? '✓ Correcto.' : `✗ No exactamente: la respuesta esperada es <b>${esc(show(prev.expected))}</b>.`} ${s.explain ? resolve(s.explain, c, api) : ''}` }));
      }
    } else if (s.type === 'conclusion') {
      box.append(el('div', { class: 'lab-text', html: resolve(s.text, c, api) }));
    }
    // controles y acciones (cualquier tipo de paso)
    const ctrls = resolve(s.controls, c, api);
    if (ctrls && ctrls.length) box.append(el('div', { class: 'lab-ctrls' }, ...ctrls.map(q => this.control(q))));
    const acts = [].concat(s.action || [], s.actions || []);
    if (acts.length) {
      const row = el('div', { class: 'lab-acts' });
      for (const a of acts) { const b = el('button', { class: 'lab-btn' }, a.label); b.addEventListener('click', () => this.act(a, b)); row.append(b); }
      box.append(row);
    }
    if (this.flash) box.append(el('div', { class: 'lab-note lab-flash' }, this.flash));
    r.append(box);
    // medidas registradas hasta ahora
    const keys = Object.keys(c.data);
    if (keys.length) r.append(el('table', { class: 'lab-data' }, el('tbody', {}, ...keys.map(k => el('tr', {}, el('td', {}, c.data[k].label), el('td', { class: 'mono' }, `${nf(c.data[k].value, c.data[k].digits)} ${c.data[k].unit}`))))));
    r.append(el('div', { class: 'lab-nav' },
      el('button', { class: 'lab-link', onclick: () => { R.back(); this.flash = ''; this.save(); this.render(); }, disabled: R.i === 0 }, '← Anterior'),
      el('button', { class: 'lab-btn primary', onclick: () => { if (R.next()) { this.flash = ''; this.save(); this.render(); this.root.scrollTop = 0; } }, disabled: !R.canNext() }, R.i === L.steps.length - 1 ? 'Terminar y ver el informe' : 'Siguiente →')));
  }

  renderReport(r) {
    const R = this.run;
    const name = el('input', { type: 'text', class: 'lab-in', placeholder: 'Tu nombre (para el informe)', value: this.student, 'aria-label': 'Nombre del alumno' });
    const out = el('textarea', { class: 'lab-report mono', readonly: true, rows: 14, 'aria-label': 'Informe de la práctica' });
    const refresh = () => { this.student = name.value; try { localStorage.setItem('labs.student', name.value); } catch { /* nada */ } out.value = R.report(name.value).text; };
    name.addEventListener('input', refresh);
    refresh();
    const msg = el('span', { class: 'lab-note' });
    const copy = () => {
      const done = t => { msg.textContent = t; };
      try { navigator.clipboard.writeText(out.value).then(() => done('Informe copiado.'), () => { out.focus(); out.select(); done('Selecciona y copia el texto (Ctrl+C).'); }); }
      catch { out.focus(); out.select(); done('Selecciona y copia el texto (Ctrl+C).'); }
    };
    const dl = (text, file, type) => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = file; a.click(); };
    const top = window.self === window.top;     // dentro del visor de Artifacts las descargas están bloqueadas
    r.append(el('div', { class: 'lab-step lab-done' },
      el('div', { class: 'lab-q' }, el('b', {}, '¡Práctica terminada! '), 'Este es tu informe. Escribe tu nombre y cópialo para entregarlo.'),
      name, out,
      el('div', { class: 'lab-nav' },
        el('button', { class: 'lab-btn primary', onclick: copy }, 'Copiar informe'),
        top ? el('button', { class: 'lab-btn', onclick: () => dl(out.value, `informe_${R.lab.id}.txt`, 'text/plain') }, 'Descargar .txt') : null,
        top ? el('button', { class: 'lab-btn', onclick: () => dl(R.report(name.value).csv, `medidas_${R.lab.id}.csv`, 'text/csv') }, 'Medidas .csv') : null),
      msg,
      el('div', { class: 'lab-nav' }, el('button', { class: 'lab-link', onclick: () => { R.done = false; this.save(); this.render(); } }, '← Volver al último paso'), el('button', { class: 'lab-link', onclick: () => this.renderList() }, 'Otras prácticas'))));
  }
}

/** Abre la práctica indicada en el enlace (#practica-<id>), si existe. */
export function labFromHash(labs) {
  const m = /^#practica-([\w-]+)$/.exec(location.hash || '');
  return m && labs.find(l => l.id === m[1]) ? m[1] : null;
}
