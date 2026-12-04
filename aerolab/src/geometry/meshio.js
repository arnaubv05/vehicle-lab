// Lectura de mallas 3D exportadas desde CAD. CATIA no tiene un formato nativo legible fuera de Dassault
// (.CATPart es cerrado): se exporta con «Guardar como → .stl». Se leen STL binario, STL ASCII y OBJ.
// Resultado: sopa de triángulos (9 floats por triángulo, unidades del archivo) y los sólidos con nombre.

export function parseMesh(buf, fileName = '') {
  const ext = (fileName.split('.').pop() || '').toLowerCase();
  const u8 = new Uint8Array(buf);
  const text = () => new TextDecoder().decode(u8);
  if (ext === 'obj') return parseOBJ(text());
  if (ext === 'step' || ext === 'stp' || ext === 'catpart' || ext === 'catproduct' || ext === 'igs' || ext === 'iges') {
    throw new Error(`Los archivos .${ext} no se pueden leer en el navegador. Exporta desde CATIA a STL (Archivo → Guardar como → tipo stl) y vuelve a importarlo.`);
  }
  if (buf.byteLength >= 84) {
    const n = new DataView(buf).getUint32(80, true);
    if (84 + 50 * n === buf.byteLength) return parseSTLBinary(buf, n);
  }
  const head = new TextDecoder().decode(u8.subarray(0, Math.min(2048, u8.length)));
  if (/^\s*solid/i.test(head) && /facet/i.test(head)) return parseSTLAscii(text());
  if (buf.byteLength >= 84) {
    // binario con tamaño que no cuadra (algunos exportadores añaden bytes al final)
    const n = Math.min(new DataView(buf).getUint32(80, true), Math.floor((buf.byteLength - 84) / 50));
    if (n > 0) return parseSTLBinary(buf, n);
  }
  throw new Error('Formato no reconocido. Usa STL (binario o ASCII) u OBJ.');
}

function parseSTLBinary(buf, n) {
  const dv = new DataView(buf);
  const tris = new Float32Array(n * 9);
  let o = 84;
  for (let t = 0; t < n; t++) {
    o += 12;                                       // normal (se recalcula a partir de los vértices)
    for (let k = 0; k < 9; k++) { tris[t * 9 + k] = dv.getFloat32(o, true); o += 4; }
    o += 2;
  }
  return { tris, solids: [{ name: 'sólido', start: 0, count: n }], format: 'STL binario' };
}

function parseSTLAscii(txt) {
  const out = [], solids = [];
  let cur = null;
  const re = /^\s*(solid|endsolid|vertex)\b(.*)$/gim;
  let m;
  while ((m = re.exec(txt))) {
    const kw = m[1].toLowerCase();
    if (kw === 'solid') { cur = { name: m[2].trim() || `sólido ${solids.length + 1}`, start: out.length / 9, count: 0 }; solids.push(cur); }
    else if (kw === 'endsolid') { if (cur) cur.count = out.length / 9 - cur.start; cur = null; }
    else { const v = m[2].trim().split(/\s+/).map(Number); out.push(v[0], v[1], v[2]); }
  }
  if (cur) cur.count = out.length / 9 - cur.start;
  const nt = Math.floor(out.length / 9);
  return { tris: Float32Array.from(out.slice(0, nt * 9)), solids: solids.length ? solids : [{ name: 'sólido', start: 0, count: nt }], format: 'STL ASCII' };
}

function parseOBJ(txt) {
  const v = [], out = [], solids = [];
  let cur = { name: 'objeto', start: 0, count: 0 };
  solids.push(cur);
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('v ')) { const p = line.slice(2).trim().split(/\s+/).map(Number); v.push(p[0], p[1], p[2]); }
    else if (line.startsWith('o ') || line.startsWith('g ')) {
      cur.count = out.length / 9 - cur.start;
      cur = { name: line.slice(2).trim() || `objeto ${solids.length + 1}`, start: out.length / 9, count: 0 };
      solids.push(cur);
    } else if (line.startsWith('f ')) {
      const nv = v.length / 3;
      const idx = line.slice(2).trim().split(/\s+/).map(s => { const i = parseInt(s.split('/')[0], 10); return i < 0 ? nv + i : i - 1; });
      for (let k = 1; k + 1 < idx.length; k++) for (const q of [idx[0], idx[k], idx[k + 1]]) out.push(v[3 * q], v[3 * q + 1], v[3 * q + 2]);
    }
  }
  cur.count = out.length / 9 - cur.start;
  return { tris: Float32Array.from(out), solids: solids.filter(s => s.count > 0), format: 'OBJ' };
}

/**
 * Estado de la malla: caja, área, volumen (por el teorema de la divergencia) y bordes abiertos.
 * Una malla cerrada («estanca») tiene cada arista compartida por exactamente dos triángulos.
 */
export function meshStats(tris) {
  const n = tris.length / 9;
  const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i += 3) for (let a = 0; a < 3; a++) { bb[a] = Math.min(bb[a], tris[i + a]); bb[a + 3] = Math.max(bb[a + 3], tris[i + a]); }
  const diag = Math.hypot(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]) || 1;
  const eps = diag * 1e-6;
  const ids = new Map(), edge = new Map();
  let nid = 0, area = 0, vol = 0, degenerate = 0;
  const vid = (x, y, z) => { const k = `${Math.round(x / eps)},${Math.round(y / eps)},${Math.round(z / eps)}`; let i = ids.get(k); if (i === undefined) { i = nid++; ids.set(k, i); } return i; };
  for (let t = 0; t < n; t++) {
    const o = 9 * t;
    const ax = tris[o], ay = tris[o + 1], az = tris[o + 2], bx = tris[o + 3], by = tris[o + 4], bz = tris[o + 5], cx = tris[o + 6], cy = tris[o + 7], cz = tris[o + 8];
    const ux = bx - ax, uy = by - ay, uz = bz - az, wx = cx - ax, wy = cy - ay, wz = cz - az;
    const nx = uy * wz - uz * wy, ny = uz * wx - ux * wz, nz = ux * wy - uy * wx;
    const a2 = Math.hypot(nx, ny, nz);
    if (a2 < eps * eps) degenerate++;
    area += a2 / 2;
    vol += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    const i0 = vid(ax, ay, az), i1 = vid(bx, by, bz), i2 = vid(cx, cy, cz);
    for (const [p, q] of [[i0, i1], [i1, i2], [i2, i0]]) {
      if (p === q) continue;
      const k = p < q ? p * 4294967296 + q : q * 4294967296 + p;
      edge.set(k, (edge.get(k) || 0) + 1);
    }
  }
  let open = 0, nonManifold = 0;
  for (const c of edge.values()) { if (c === 1) open++; else if (c > 2) nonManifold++; }
  return { nTri: n, nVert: nid, bbox: bb, diag, area, volume: vol, open, nonManifold, degenerate, watertight: open === 0 && nonManifold === 0 };
}
