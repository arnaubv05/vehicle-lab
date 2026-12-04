// Explicaciones breves: icono ⓘ con una burbuja que aparece al pasar el ratón, con el foco del teclado
// o al tocarlo (móvil). Una sola burbuja flotante compartida por toda la interfaz.
import { el } from './dom.js';

let pop = null, owner = null, hideT = 0;

function ensurePop() {
  if (pop) return pop;
  pop = el('div', { class: 'tip-pop', role: 'tooltip', id: 'tipPop' });
  document.body.append(pop);
  document.addEventListener('pointerdown', e => { if (owner && !owner.contains(e.target)) hide(); }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
  window.addEventListener('scroll', () => hide(), true);
  return pop;
}

function show(target, text, extra, title) {
  const p = ensurePop();
  clearTimeout(hideT);
  owner = target;
  p.innerHTML = '';
  if (title) p.append(el('div', { class: 'tip-title' }, title));
  p.append(el('div', {}, text));
  if (extra) p.append(el('div', { class: 'tip-extra' }, extra));
  p.classList.add('show');
  target.setAttribute('aria-describedby', 'tipPop');
  // colocar junto al icono sin salirse de la ventana
  const r = target.getBoundingClientRect();
  const w = Math.min(280, window.innerWidth - 24);
  p.style.width = w + 'px';
  let x = r.left + r.width / 2 - w / 2;
  x = Math.max(12, Math.min(window.innerWidth - w - 12, x));
  p.style.left = x + 'px';
  const h = p.offsetHeight;
  const below = r.bottom + 8 + h < window.innerHeight;
  p.style.top = (below ? r.bottom + 8 : r.top - 8 - h) + 'px';
}

function hide() {
  if (!pop) return;
  pop.classList.remove('show');
  if (owner) owner.removeAttribute('aria-describedby');
  owner = null;
}

/**
 * Icono de información accesible.
 * @param text  explicación (1–2 frases)
 * @param extra línea secundaria opcional (rango, valor por defecto…)
 * @param title nombre del parámetro (útil cuando la etiqueta se corta en pantallas estrechas)
 */
export function infoIcon(text, extra = '', title = '') {
  const b = el('button', { type: 'button', class: 'info-i', 'aria-label': (title ? title + ': ' : 'Qué es: ') + text }, 'i');
  b.addEventListener('mouseenter', () => show(b, text, extra, title));
  b.addEventListener('mouseleave', () => { hideT = setTimeout(hide, 120); });
  b.addEventListener('focus', () => show(b, text, extra, title));
  b.addEventListener('blur', hide);
  b.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); owner === b ? hide() : show(b, text, extra, title); });
  return b;
}

/** Etiqueta con icono ⓘ a la derecha. */
export function labelWithInfo(label, text, extra = '', attrs = {}) {
  return el('span', { class: 'lbl-info', ...attrs }, el('span', { class: 'lbl-text' }, label), infoIcon(text, extra, label));
}
