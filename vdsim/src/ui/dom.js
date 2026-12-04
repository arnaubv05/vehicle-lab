// Utilidades mínimas de DOM.
export function el(tag, attrs = {}, ...children) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null && c !== false) e.append(c.nodeType ? c : document.createTextNode(String(c)));
  return e;
}
export const $ = (sel, root = document) => root.querySelector(sel);
export function fmtLap(t) {
  if (!Number.isFinite(t)) return '—:—.———';
  const m = Math.floor(t / 60), s = t - 60 * m;
  return `${m}:${s.toFixed(3).padStart(6, '0')}`;
}
export function fmtDelta(d, digits = 3) {
  if (!Number.isFinite(d)) return '—';
  return (d >= 0 ? '+' : '−') + Math.abs(d).toFixed(digits);
}
