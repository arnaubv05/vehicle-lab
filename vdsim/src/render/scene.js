// Render 3D con Three.js. Solo lee el estado de la simulación (interpolado); no participa en la física.
// Mundo: x este, y norte (plano)  →  Three: X = x, Z = −y, Y arriba.

import * as THREE from 'three';

const toV3 = (x, y, h = 0) => new THREE.Vector3(x, h, -y);

export const CAMERAS = ['chase', 'top', 'map', 'tv'];
export const CAMERA_LABELS = { chase: 'Persecución', top: 'Cenital', map: 'Cenital (pista)', tv: 'TV', free: 'Libre (ratón)' };
const WHEEL_COLORS = [0x34d399, 0xf4d35e, 0xff6b6b];   // asfalto, piano, fuera

export class Renderer {
  constructor(canvas, track, line) {
    this.canvas = canvas; this.track = track; this.line = line;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x9fc3e0);
    this.scene.fog = new THREE.Fog(0xb7d0e6, 400, 2600);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 6000);
    this.camMode = 'chase';
    this.camPos = new THREE.Vector3(); this.camLook = new THREE.Vector3();
    this.firstFrame = true;

    // luces
    const hemi = new THREE.HemisphereLight(0xdfefff, 0x4a6a3a, 0.9);
    this.scene.add(hemi);
    const sun = new THREE.DirectionalLight(0xfff2dd, 2.2);
    sun.position.set(300, 500, 200);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    const sc = sun.shadow.camera; sc.left = -40; sc.right = 40; sc.top = 40; sc.bottom = -40; sc.near = 10; sc.far = 1500;
    this.sun = sun;
    this.scene.add(sun); this.scene.add(sun.target);

    this.buildGround();
    this.buildTrack();
    this.buildRacingLine();
    this.buildScenery();
    this.car = this.buildCar();
    this.scene.add(this.car.root);
    this.free = { x: 45, y: 50, h: 600 };
    this.editor = new THREE.Group();          // objetos del editor de trazada (solo visibles al editar)
    this.editor.visible = false;
    this.scene.add(this.editor);
    this.ghosts = [];
    this.handleObjs = [];
    this.labels = new THREE.Group();
    this.scene.add(this.labels);
    this.raycaster = new THREE.Raycaster();
    this.groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    this.quality = 2;
    this.resize();
  }

  buildGround() {
    const g = new THREE.PlaneGeometry(6000, 6000);
    const tex = this.noiseTexture('#4f7a3c', '#5d8a46', 256, 40);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping; tex.repeat.set(300, 300);
    const m = new THREE.MeshLambertMaterial({ map: tex });
    const ground = new THREE.Mesh(g, m);
    ground.rotation.x = -Math.PI / 2; ground.position.y = -0.02;
    ground.receiveShadow = true;
    this.scene.add(ground);
  }

  noiseTexture(c1, c2, size, n) {
    const cv = document.createElement('canvas'); cv.width = cv.height = size;
    const ctx = cv.getContext('2d');
    ctx.fillStyle = c1; ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = c2;
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < n * 30; i++) { ctx.globalAlpha = 0.25 + 0.5 * rnd(); ctx.fillRect(rnd() * size, rnd() * size, 1 + rnd() * 3, 1 + rnd() * 3); }
    ctx.globalAlpha = 1;
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  /** Cinta entre offsets n0 y n1 respecto a la línea central, con colores por vértice opcionales. */
  ribbon(n0, n1, h, mask, colorFn) {
    const t = this.track, N = t.N;
    const pos = [], col = [], idx = [];
    let vi = 0;
    for (let i = 0; i <= N; i++) {
      const k = i % N;
      pos.push(t.x[k] + t.nx[k] * n0, h, -(t.y[k] + t.ny[k] * n0));
      pos.push(t.x[k] + t.nx[k] * n1, h, -(t.y[k] + t.ny[k] * n1));
      const c = colorFn ? colorFn(k) : [1, 1, 1];
      col.push(c[0], c[1], c[2], c[0], c[1], c[2]);
      if (i > 0 && (!mask || mask[k] || mask[(k - 1 + N) % N])) idx.push(vi - 2, vi, vi - 1, vi - 1, vi, vi + 1);
      vi += 2;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  buildTrack() {
    const t = this.track, hw = t.halfWidth;
    const asphaltTex = this.noiseTexture('#3b3d40', '#2f3134', 256, 60);
    asphaltTex.wrapS = asphaltTex.wrapT = THREE.RepeatWrapping;
    const road = new THREE.Mesh(this.ribbon(-hw, hw, 0.01), new THREE.MeshLambertMaterial({ map: asphaltTex, color: 0xffffff, side: THREE.DoubleSide }));
    // coordenadas UV a lo largo de la pista
    const uv = [];
    for (let i = 0; i <= t.N; i++) { const s = (i * t.ds) / 8; uv.push(s, 0, s, 1.5); }
    road.geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    road.receiveShadow = true;
    this.scene.add(road);
    // líneas blancas de borde
    const white = new THREE.MeshBasicMaterial({ color: 0xe8e8e8, side: THREE.DoubleSide });
    this.scene.add(new THREE.Mesh(this.ribbon(hw - 0.25, hw - 0.05, 0.02), white));
    this.scene.add(new THREE.Mesh(this.ribbon(-hw + 0.05, -hw + 0.25, 0.02), white));
    // pianos rojo/blanco
    const kw = t.kerbWidth;
    const kc = k => (Math.floor(k * t.ds / 3) % 2 ? [0.85, 0.1, 0.1] : [0.95, 0.95, 0.95]);
    const kerbMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
    this.scene.add(new THREE.Mesh(this.ribbon(hw, hw + kw, 0.03, t.kerbL, kc), kerbMat));
    this.scene.add(new THREE.Mesh(this.ribbon(-hw - kw, -hw, 0.03, t.kerbR, kc), kerbMat));
    // escapatoria de asfalto/grava junto a los pianos
    const runoff = new THREE.MeshLambertMaterial({ color: 0xb9a77f, side: THREE.DoubleSide });
    const outerMask = new Uint8Array(t.N);
    for (let i = 0; i < t.N; i++) outerMask[i] = Math.abs(t.kappa[i]) > 1 / 220 ? 1 : 0;
    this.scene.add(new THREE.Mesh(this.ribbon(hw + kw, hw + kw + 10, 0.005, outerMask), runoff));
    this.scene.add(new THREE.Mesh(this.ribbon(-hw - kw - 10, -hw - kw, 0.005, outerMask), runoff));

    // línea de meta (cuadros)
    const cv = document.createElement('canvas'); cv.width = 128; cv.height = 16;
    const ctx = cv.getContext('2d');
    for (let i = 0; i < 16; i++) for (let j = 0; j < 2; j++) { ctx.fillStyle = (i + j) % 2 ? '#111' : '#fff'; ctx.fillRect(i * 8, j * 8, 8, 8); }
    const ft = new THREE.CanvasTexture(cv);
    const fin = new THREE.Mesh(new THREE.PlaneGeometry(2 * hw, 1.6), new THREE.MeshBasicMaterial({ map: ft }));
    fin.rotation.x = -Math.PI / 2;
    fin.rotation.z = Math.atan2(t.ty[0], t.tx[0]) + Math.PI / 2;
    fin.position.copy(toV3(t.x[0], t.y[0], 0.035));
    this.scene.add(fin);
    // pórtico de meta
    const gantryMat = new THREE.MeshLambertMaterial({ color: 0x223344 });
    const nx = t.nx[0], ny = t.ny[0];
    for (const sgn of [-1, 1]) {
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.6, 7, 0.6), gantryMat);
      post.position.copy(toV3(t.x[0] + nx * sgn * (hw + 2), t.y[0] + ny * sgn * (hw + 2), 3.5));
      post.castShadow = true;
      this.scene.add(post);
    }
    const beam = new THREE.Mesh(new THREE.BoxGeometry(1.2, 1.2, 2 * hw + 5), gantryMat);
    beam.position.copy(toV3(t.x[0], t.y[0], 7));
    beam.rotation.y = Math.atan2(t.ty[0], t.tx[0]);
    this.scene.add(beam);
  }

  /**
   * Trazada como cinta sobre el asfalto (no como línea de 1 px): su anchura se adapta a la altura de la
   * cámara para que los colores (velocidad o zonas del piloto) se vean también desde arriba.
   */
  buildRacingLine() {
    const L = this.line, N = L.N, nv = (N + 1) * 2;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(nv * 3), 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(nv * 3).fill(1), 3));
    const idx = [];
    for (let i = 0; i < N; i++) { const a = 2 * i; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    g.setIndex(idx);
    this.lineW = 0.35;
    this.lineMesh = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide }));
    this.lineMesh.renderOrder = 2;
    this.writeLinePositions();
    this.lineMesh.visible = true;
    this.scene.add(this.lineMesh);
  }

  writeLinePositions() {
    const L = this.line, p = this.lineMesh.geometry.attributes.position, h = this.lineW / 2;
    for (let i = 0; i <= L.N; i++) {
      const k = i % L.N;
      p.setXYZ(2 * i, L.x[k] + L.nx[k] * h, 0.05, -(L.y[k] + L.ny[k] * h));
      p.setXYZ(2 * i + 1, L.x[k] - L.nx[k] * h, 0.05, -(L.y[k] - L.ny[k] * h));
    }
    p.needsUpdate = true;
    this.lineMesh.geometry.computeBoundingSphere();
  }

  setLineVertexColor(i, r, g, b) {
    const c = this.lineMesh.geometry.attributes.color;
    c.setXYZ(2 * i, r, g, b); c.setXYZ(2 * i + 1, r, g, b);
  }

  /** Colorea la trazada según el perfil de velocidad (rojo lento → verde rápido). */
  setLineSpeeds(v) {
    if (!this.lineMesh || !v) return;
    let lo = Infinity, hi = -Infinity;
    for (const x of v) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
    const col = new THREE.Color();
    for (let i = 0; i <= this.line.N; i++) {
      const f = (v[i % this.line.N] - lo) / (hi - lo || 1);
      col.setHSL(0.33 * f, 0.9, 0.5);
      this.setLineVertexColor(i, col.r, col.g, col.b);
    }
    this.lineMesh.geometry.attributes.color.needsUpdate = true;
  }

  /** Colores arbitrarios por punto de la trazada (Float32Array N·3, RGB lineal 0..1). */
  setLineColors(rgb) {
    if (!this.lineMesh || !rgb) return;
    const N = this.line.N;
    for (let i = 0; i <= N; i++) { const k = (i % N) * 3; this.setLineVertexColor(i, rgb[k], rgb[k + 1], rgb[k + 2]); }
    this.lineMesh.geometry.attributes.color.needsUpdate = true;
  }

  /** Sustituye la geometría de la trazada (trazada editada). Conserva los colores si el número de puntos no cambia. */
  setLine(line) {
    const old = this.line;
    this.line = line;
    if (!this.lineMesh) return;
    if (old && old.N === line.N) this.writeLinePositions();
    else {
      const vis = this.lineMesh.visible;
      this.scene.remove(this.lineMesh); this.lineMesh.geometry.dispose();
      this.buildRacingLine();
      this.lineMesh.visible = vis;
    }
  }

  // ---------------------------------------------------------------- editor de trazada

  /** Punto del suelo (x, y del mundo) bajo un punto de la pantalla, o null. */
  screenToGround(clientX, clientY) {
    const r = this.canvas.getBoundingClientRect();
    const ndc = new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hit = new THREE.Vector3();
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, hit)) return null;
    return { x: hit.x, y: -hit.z };
  }

  /** Posición en pantalla (px relativos al lienzo) de un punto del mundo. */
  worldToScreen(x, y, h = 0) {
    const v = toV3(x, y, h).project(this.camera);
    return { x: (v.x + 1) / 2 * this.canvas.clientWidth, y: (1 - v.y) / 2 * this.canvas.clientHeight, behind: v.z > 1 };
  }

  /** Metros del mundo por píxel en el centro de la vista (para tolerancias de selección). */
  metersPerPixel() {
    const d = this.camera.position.y || 100;
    return 2 * d * Math.tan(this.camera.fov * Math.PI / 360) / (this.canvas.clientHeight || 600);
  }

  setFreeView(v) { Object.assign(this.free, v); this.free.h = Math.max(18, Math.min(2000, this.free.h)); }

  setEditorVisible(on) { this.editor.visible = on; }

  /** Silueta semitransparente del coche con sus dimensiones reales (k = 0 cursor, 1 punto seleccionado). */
  buildGhost(fp, tint) {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshBasicMaterial({ color: tint, transparent: true, opacity: 0.38, depthWrite: false });
    for (const part of fp.parts) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(part.x1 - part.x0, 0.05, 2 * part.hw), bodyMat);
      m.position.set((part.x0 + part.x1) / 2, 0.16, 0);
      g.add(m);
    }
    // contorno exterior (rectángulo que envuelve el coche) para ver bien las dimensiones
    const hwid = fp.halfWidth;
    const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(fp.front, 0.2, -hwid), new THREE.Vector3(fp.front, 0.2, hwid),
      new THREE.Vector3(fp.rear, 0.2, hwid), new THREE.Vector3(fp.rear, 0.2, -hwid)]),
    new THREE.LineBasicMaterial({ color: tint, transparent: true, opacity: 0.9 }));
    g.add(outline);
    const wheels = fp.wheels.map(w => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w.d, 0.08, w.w), new THREE.MeshBasicMaterial({ color: WHEEL_COLORS[0], transparent: true, opacity: 0.85, depthWrite: false }));
      m.position.set(w.x, 0.22, -w.y);
      g.add(m);
      return m;
    });
    g.userData.wheels = wheels;
    g.visible = false;
    g.renderOrder = 5;
    this.editor.add(g);
    return g;
  }

  /**
   * Coloca una silueta. pose = {x, y, psi, wheels: [{type}]} o null para ocultarla.
   * Ruedas: verde = asfalto, amarillo = piano, rojo = fuera.
   */
  setGhost(k, pose, fp) {
    if (!this.ghosts[k]) this.ghosts[k] = this.buildGhost(fp, k === 0 ? 0xcfe3ff : 0xffd88a);
    const g = this.ghosts[k];
    if (!pose) { g.visible = false; return; }
    g.visible = true;
    g.position.set(pose.x, 0, -pose.y);
    g.rotation.set(0, pose.psi, 0);
    g.userData.wheels.forEach((m, i) => m.material.color.setHex(WHEEL_COLORS[Math.min(2, pose.wheels[i].type)]));
  }

  /** Puntos de control: disco + guía lateral (la dirección en la que se puede mover) en el seleccionado. */
  setHandles(list, maxOff) {
    for (const o of this.handleObjs) { this.editor.remove(o); o.traverse(c => { if (c.geometry) c.geometry.dispose(); }); }
    this.handleObjs = [];
    for (const h of list) {
      const g = new THREE.Group();
      const disc = new THREE.Mesh(new THREE.CircleGeometry(h.sel ? 0.55 : 0.6, 24), new THREE.MeshBasicMaterial({ color: h.sel ? 0xffd88a : 0x4e9fff, transparent: true, opacity: 0.8, depthWrite: false }));
      disc.rotation.x = -Math.PI / 2;
      disc.position.set(h.x, 0.25, -h.y);
      g.add(disc);
      const ring = new THREE.Mesh(new THREE.RingGeometry(h.sel ? 0.55 : 0.6, h.sel ? 0.8 : 0.78, 24), new THREE.MeshBasicMaterial({ color: 0x0a0d12, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.position.set(h.x, 0.24, -h.y);
      g.add(ring);
      if (h.sel) {
        const a = toV3(h.cx + h.nx * maxOff, h.cy + h.ny * maxOff, 0.1), b = toV3(h.cx - h.nx * maxOff, h.cy - h.ny * maxOff, 0.1);
        g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints([a, b]), new THREE.LineDashedMaterial({ color: 0xffd88a, dashSize: 0.6, gapSize: 0.4 })));
        g.children[g.children.length - 1].computeLineDistances();
      }
      g.renderOrder = 6;
      this.editor.add(g);
      this.handleObjs.push(g);
    }
  }

  /**
   * Contorno de las ruedas exteriores a lo largo de la trazada, coloreado por el estado de límites de pista
   * (0 asfalto verde, 1 piano amarillo, 2 alguna rueda fuera naranja, 3 las cuatro fuera rojo).
   */
  setEnvelope(line, status, half) {
    const cols = [[0.2, 0.83, 0.6], [0.96, 0.83, 0.37], [1, 0.55, 0.2], [1, 0.25, 0.25]];
    const build = sign => {
      const pts = [], c = [];
      for (let i = 0; i <= line.N; i++) {
        const k = i % line.N;
        pts.push(line.x[k] + sign * half * line.nx[k], 0.07, -(line.y[k] + sign * half * line.ny[k]));
        const q = cols[status[k]];
        c.push(q[0], q[1], q[2]);
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(c, 3));
      return g;
    };
    if (!this.envelope) {
      const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.95 });
      this.envelope = [new THREE.Line(build(1), mat), new THREE.Line(build(-1), mat)];
      this.editor.add(...this.envelope);
    } else {
      this.envelope.forEach((l, j) => { l.geometry.dispose(); l.geometry = build(j === 0 ? 1 : -1); });
    }
  }

  /** Etiquetas de curva (T1, T2…) visibles en las cámaras cenitales. list = [{x, y, text, color}] */
  setCornerLabels(list) {
    for (const s of [...this.labels.children]) { this.labels.remove(s); s.material.map.dispose(); s.material.dispose(); }
    for (const it of list) {
      const cv = document.createElement('canvas'); cv.width = 128; cv.height = 64;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = 'rgba(10,13,18,0.85)';
      ctx.beginPath(); ctx.roundRect(4, 10, 120, 44, 10); ctx.fill();
      ctx.strokeStyle = it.color || '#8b98a8'; ctx.lineWidth = 5; ctx.stroke();
      ctx.fillStyle = '#ffffff'; ctx.font = 'bold 30px system-ui, Segoe UI, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(it.text, 64, 33);
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
      sp.position.copy(toV3(it.x, it.y, 6));
      sp.userData.base = 1;
      sp.renderOrder = 10;
      this.labels.add(sp);
    }
  }

  /** Distancia de la cámara al coche (para el sonido: volumen y filtro según lo lejos que se escucha). */
  cameraDistance() { return this.camera.position.distanceTo(this.car.root.position); }

  buildScenery() {
    const t = this.track;
    // tribunas a lo largo de la recta principal y en curvas emblemáticas
    const standMat = new THREE.MeshLambertMaterial({ color: 0x8c96a3 });
    const roofMat = new THREE.MeshLambertMaterial({ color: 0xd9dde2 });
    const crowdTex = this.noiseTexture('#5a6470', '#c23b3b', 128, 120);
    const crowdMat = new THREE.MeshLambertMaterial({ map: crowdTex });
    const addStand = (s, side, len) => {
      const i = t.indexOf(s);
      const off = side * (t.halfWidth + 18);
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.BoxGeometry(len, 8, 14), standMat);
      base.position.y = 4; g.add(base);
      const crowd = new THREE.Mesh(new THREE.BoxGeometry(len, 0.2, 12), crowdMat);
      crowd.position.set(0, 8.2, 0); crowd.rotation.x = side * -0.35; g.add(crowd);
      const roof = new THREE.Mesh(new THREE.BoxGeometry(len, 0.4, 16), roofMat);
      roof.position.y = 14; g.add(roof);
      g.position.copy(toV3(t.x[i] + t.nx[i] * off, t.y[i] + t.ny[i] * off, 0));
      g.rotation.y = Math.atan2(t.ty[i], t.tx[i]);
      g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
      this.scene.add(g);
    };
    for (let s = 60; s < 560; s += 130) addStand(t.length - s, 1, 110);
    addStand(250, 1, 120);
    // edificio de boxes al otro lado de la recta
    const ip = t.indexOf(t.length - 120);
    const off = -(t.halfWidth + 30);
    const pit = new THREE.Group();
    const wall = new THREE.Mesh(new THREE.BoxGeometry(360, 7, 18), new THREE.MeshLambertMaterial({ color: 0xe6e9ee }));
    wall.position.y = 3.5; pit.add(wall);
    const glass = new THREE.Mesh(new THREE.BoxGeometry(360, 2.2, 18.4), new THREE.MeshLambertMaterial({ color: 0x2a3d52 }));
    glass.position.y = 5.2; pit.add(glass);
    const roof = new THREE.Mesh(new THREE.BoxGeometry(364, 0.6, 24), new THREE.MeshLambertMaterial({ color: 0xc23b3b }));
    roof.position.set(0, 7.3, 2); pit.add(roof);
    for (let k = -8; k <= 8; k++) {           // portones de garaje
      const door = new THREE.Mesh(new THREE.BoxGeometry(14, 3.6, 0.3), new THREE.MeshLambertMaterial({ color: 0x3b4450 }));
      door.position.set(k * 20, 1.8, 9.1); pit.add(door);
    }
    pit.position.copy(toV3(t.x[ip] + t.nx[ip] * off, t.y[ip] + t.ny[ip] * off, 0));
    pit.rotation.y = Math.atan2(t.ty[ip], t.tx[ip]) + Math.PI;
    pit.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    this.scene.add(pit);
    // calle de boxes
    const pitLane = new THREE.Mesh(new THREE.PlaneGeometry(380, 12), new THREE.MeshLambertMaterial({ color: 0x4a4d52 }));
    pitLane.rotation.x = -Math.PI / 2; pitLane.rotation.z = Math.atan2(t.ty[ip], t.tx[ip]);
    const off2 = -(t.halfWidth + 13);
    pitLane.position.copy(toV3(t.x[ip] + t.nx[ip] * off2, t.y[ip] + t.ny[ip] * off2, 0.008));
    pitLane.receiveShadow = true;
    this.scene.add(pitLane);
    // barreras de neumáticos en las curvas (cilindros instanciados)
    // árboles instanciados lejos de la pista
    const trunk = new THREE.CylinderGeometry(0.25, 0.35, 3, 6);
    const crown = new THREE.ConeGeometry(2.4, 7, 7);
    const nT = 700;
    const imT = new THREE.InstancedMesh(trunk, new THREE.MeshLambertMaterial({ color: 0x5b4330 }), nT);
    const imC = new THREE.InstancedMesh(crown, new THREE.MeshLambertMaterial({ color: 0x2f5a2a }), nT);
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), sc = new THREE.Vector3();
    let placed = 0, tries = 0;
    const pr = {};
    while (placed < nT && tries < 20000) {
      tries++;
      const x = -900 + rnd() * 1900, y = -900 + rnd() * 2000;
      t.project(x, y, -1, pr);
      if (Math.abs(pr.n) < 45) continue;
      const k = 0.7 + rnd() * 0.8;
      sc.set(k, k, k);
      m.compose(toV3(x, y, 1.5 * k), q, sc); imT.setMatrixAt(placed, m);
      m.compose(toV3(x, y, (3 + 3.5) * k), q, sc); imC.setMatrixAt(placed, m);
      placed++;
    }
    imT.count = imC.count = placed;
    imC.castShadow = true;
    this.scene.add(imT, imC);
    // carteles de distancia antes de las frenadas principales
    const boardMat = new THREE.MeshLambertMaterial({ color: 0xf2f2f2 });
    for (const c of t.corners) {
      if (c.radius > 160) continue;
      for (const d of [100, 200]) {
        const s = c.s - 120 - d;
        const i = t.indexOf(s);
        const side = c.kappa > 0 ? -1 : 1;
        const b = new THREE.Mesh(new THREE.BoxGeometry(0.2, 1.4, 1.2), boardMat);
        const o = side * (t.halfWidth + 3);
        b.position.copy(toV3(t.x[i] + t.nx[i] * o, t.y[i] + t.ny[i] * o, 1.2));
        b.rotation.y = Math.atan2(t.ty[i], t.tx[i]);
        this.scene.add(b);
      }
    }
  }

  /** Monoplaza low-poly (diseño propio). */
  buildCar() {
    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);
    const paint = new THREE.MeshStandardMaterial({ color: 0x0f5fa8, metalness: 0.3, roughness: 0.45 });
    const paint2 = new THREE.MeshStandardMaterial({ color: 0xf2a516, metalness: 0.3, roughness: 0.45 });
    const carbon = new THREE.MeshStandardMaterial({ color: 0x1b1d21, metalness: 0.2, roughness: 0.7 });
    const add = (geo, mat, x, y, z, parent = body) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; parent.add(m); return m; };
    // la carrocería se dibuja respecto al CdG (x adelante, -z izquierda), altura sobre el suelo
    // monocasco + morro
    add(new THREE.BoxGeometry(2.4, 0.42, 0.62), paint, 0.2, 0.42, 0);
    const nose = add(new THREE.BoxGeometry(1.6, 0.22, 0.34), paint, 1.95, 0.36, 0);
    nose.rotation.z = -0.08;
    // pontones
    add(new THREE.BoxGeometry(1.5, 0.38, 0.42), paint, -0.25, 0.36, 0.55);
    add(new THREE.BoxGeometry(1.5, 0.38, 0.42), paint, -0.25, 0.36, -0.55);
    // cubierta motor y toma de aire
    const cover = add(new THREE.BoxGeometry(1.7, 0.36, 0.52), paint2, -1.05, 0.62, 0);
    cover.rotation.z = 0.06;
    add(new THREE.BoxGeometry(0.4, 0.38, 0.3), carbon, -0.15, 0.92, 0);
    // casco y halo
    add(new THREE.SphereGeometry(0.17, 16, 12), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.3 }), 0.35, 0.78, 0);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(0.33, 0.035, 8, 20, Math.PI), carbon);
    halo.rotation.set(Math.PI / 2, 0, Math.PI / 2); halo.position.set(0.45, 0.86, 0); body.add(halo);
    // fondo plano
    add(new THREE.BoxGeometry(3.4, 0.03, 1.4), carbon, -0.35, 0.05, 0);
    // alerón delantero (x = a + 0.85 ≈ 2.55)
    add(new THREE.BoxGeometry(0.45, 0.04, 1.9), paint2, 2.6, 0.12, 0);
    add(new THREE.BoxGeometry(0.3, 0.03, 1.9), carbon, 2.42, 0.18, 0);
    add(new THREE.BoxGeometry(0.55, 0.22, 0.03), carbon, 2.55, 0.15, 0.95);
    add(new THREE.BoxGeometry(0.55, 0.22, 0.03), carbon, 2.55, 0.15, -0.95);
    // alerón trasero (x = −b − 0.65 ≈ −2.05)
    this.rwFlap = add(new THREE.BoxGeometry(0.4, 0.04, 1.0), paint2, -2.1, 0.92, 0);
    add(new THREE.BoxGeometry(0.3, 0.035, 1.0), carbon, -1.95, 0.82, 0);
    add(new THREE.BoxGeometry(0.75, 0.55, 0.03), paint, -2.05, 0.78, 0.51);
    add(new THREE.BoxGeometry(0.75, 0.55, 0.03), paint, -2.05, 0.78, -0.51);
    add(new THREE.BoxGeometry(0.08, 0.5, 0.08), carbon, -1.85, 0.6, 0);
    // difusor
    const diff = add(new THREE.BoxGeometry(0.5, 0.18, 1.1), carbon, -1.8, 0.14, 0);
    diff.rotation.z = -0.3;

    // ruedas (fuera del grupo de carrocería: masas no suspendidas)
    const tyreMat = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x9aa2ab, metalness: 0.7, roughness: 0.3 });
    const markMat = new THREE.MeshBasicMaterial({ color: 0xf2d21b });
    const wheels = [];
    const p = { a: 1.705, b: 1.395, tf: 1.6, tr: 1.55 };
    const spec = [[p.a, p.tf / 2, 0.33, 0.30], [p.a, -p.tf / 2, 0.33, 0.30], [-p.b, p.tr / 2, 0.34, 0.40], [-p.b, -p.tr / 2, 0.34, 0.40]];
    for (const [x, y, R, w] of spec) {
      const hub = new THREE.Group();       // posición + viraje
      const spin = new THREE.Group();      // giro
      const tyre = new THREE.Mesh(new THREE.CylinderGeometry(R, R, w, 24), tyreMat);
      tyre.rotation.x = Math.PI / 2; tyre.castShadow = true;
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(R * 0.62, R * 0.62, w + 0.01, 16), rimMat);
      rim.rotation.x = Math.PI / 2;
      const mark = new THREE.Mesh(new THREE.BoxGeometry(0.06, R * 1.2, w + 0.02), markMat);
      spin.add(tyre, rim, mark);
      hub.add(spin);
      hub.position.set(x, R, -y);
      root.add(hub);
      wheels.push({ hub, spin, R, x, y });
    }
    return { root, body, wheels };
  }

  /** Calidad gráfica: 2 = sombras suaves 2048 y resolución completa; 1 = sombras 1024; 0 = sin sombras, resolución reducida. */
  setQuality(level) {
    level = Math.max(0, Math.min(2, level));
    if (level === this.quality) return;
    this.quality = level;
    const r = this.renderer;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    r.setPixelRatio(level === 2 ? dpr : level === 1 ? Math.min(dpr, 1) : 0.7);
    r.shadowMap.enabled = level > 0;
    r.shadowMap.type = level === 2 ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    const size = level === 2 ? 2048 : 1024;
    if (this.sun.shadow.map) { this.sun.shadow.map.dispose(); this.sun.shadow.map = null; }
    this.sun.shadow.mapSize.set(size, size);
    this.scene.traverse(o => { if (o.material) { const ms = Array.isArray(o.material) ? o.material : [o.material]; ms.forEach(m => { m.needsUpdate = true; }); } });
    this.resize();
  }

  setCamera(mode) { this.camMode = mode; this.firstFrame = true; }
  cycleCamera() { const i = CAMERAS.indexOf(this.camMode); this.setCamera(CAMERAS[(i + 1) % CAMERAS.length]); return this.camMode; }   // desde 'free' (−1) vuelve a persecución

  resize() {
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 600;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Dibuja el estado (interpolado con alpha entre el paso anterior y el actual). */
  update(veh, alpha, dtFrame) {
    const lerp = (a, b) => a + (b - a) * alpha;
    let dpsi = veh.psi - veh.prevPsi;
    const x = lerp(veh.prevX, veh.x), y = lerp(veh.prevY, veh.y), psi = veh.prevPsi + dpsi * alpha;
    const c = this.car;
    c.root.position.set(x, 0, -y);
    c.root.rotation.set(0, psi, 0);
    // carrocería: heave, cabeceo (+ morro abajo), balanceo (+ izquierda arriba)
    c.body.position.y = veh.zb;
    c.body.rotation.order = 'YZX';
    c.body.rotation.set(veh.ph, 0, -veh.th);
    c.wheels.forEach((w, i) => {
      w.hub.position.y = w.R + veh.zu[i];
      w.hub.rotation.y = i < 2 ? veh.steer : 0;
      w.spin.rotation.z = -veh.wheelAngle[i];
    });

    // sol/sombras siguiendo al coche
    this.sun.position.set(x + 120, 220, -y + 80);
    this.sun.target.position.set(x, 0, -y);

    // cámara
    const cam = this.camera;
    const fwd = new THREE.Vector3(Math.cos(psi), 0, -Math.sin(psi));
    let desiredPos, desiredLook, k = 1 - Math.exp(-(dtFrame || 0.016) * 6);
    this.scene.fog = this.camMode === 'map' || this.camMode === 'top' || this.camMode === 'free' ? null : this.fog || (this.fog = this.scene.fog);
    if (this.camMode === 'free') {
      // cámara libre cenital (editor de trazada, inspección de curvas): la mueve el ratón
      const f = this.free;
      desiredPos = new THREE.Vector3(f.x, f.h, -f.y + 0.01);
      desiredLook = new THREE.Vector3(f.x, 0, -f.y);
      cam.fov = 45; cam.up.set(0, 0, -1); k = 1;
    } else if (this.camMode === 'chase') {
      // cámara rígida en posición; solo se suaviza el rumbo (no se queda atrás a alta velocidad)
      if (this.camPsi == null || this.firstFrame) this.camPsi = psi;
      let dp = psi - this.camPsi;
      while (dp > Math.PI) dp -= 2 * Math.PI; while (dp < -Math.PI) dp += 2 * Math.PI;
      this.camPsi += dp * (1 - Math.exp(-(dtFrame || 0.016) * 7));
      const cf = new THREE.Vector3(Math.cos(this.camPsi), 0, -Math.sin(this.camPsi));
      desiredPos = new THREE.Vector3(x, 2.6, -y).addScaledVector(cf, -8.0);
      desiredLook = new THREE.Vector3(x, 0.9, -y).addScaledVector(fwd, 7);
      cam.fov = 62; cam.up.set(0, 1, 0); k = 1;
    } else if (this.camMode === 'top') {
      desiredPos = new THREE.Vector3(x, 95, -y + 0.01);
      desiredLook = new THREE.Vector3(x, 0, -y);
      cam.fov = 45; cam.up.set(0, 0, -1); k = 1;
    } else if (this.camMode === 'map') {
      desiredPos = new THREE.Vector3(45, 1750, 0.01 - 50);
      desiredLook = new THREE.Vector3(45, 0, -50);
      cam.fov = 45; cam.up.set(0, 0, -1); k = 1;
    } else {
      // cámara de TV: el poste más cercano de una serie fija a lo largo de la pista
      const t = this.track, pr = t.project(veh.x, veh.y, -1, {});
      const s0 = Math.floor(pr.s / 250) * 250 + 200;
      const i = t.indexOf(s0), side = -Math.sign(t.kappa[t.indexOf(s0 - 120)] || 1);
      const o = side * (t.halfWidth + 25);
      desiredPos = toV3(t.x[i] + t.nx[i] * o, t.y[i] + t.ny[i] * o, 9);
      desiredLook = new THREE.Vector3(x, 0.5, -y);
      cam.fov = Math.max(12, Math.min(55, 900 / Math.max(desiredPos.distanceTo(desiredLook), 10)));
      cam.up.set(0, 1, 0); k = 1;
    }
    if (this.firstFrame) { this.camPos.copy(desiredPos); this.camLook.copy(desiredLook); this.firstFrame = false; }
    else { this.camPos.lerp(desiredPos, k); this.camLook.lerp(desiredLook, Math.min(1, k * 1.6)); }
    cam.position.copy(this.camPos);
    cam.lookAt(this.camLook);
    cam.updateProjectionMatrix();
    // etiquetas de curva: solo en vistas cenitales y con tamaño constante en pantalla
    const overhead = this.camMode === 'free' || this.camMode === 'map' || this.camMode === 'top';
    // anchura de la cinta de la trazada: ~2,5 px en vistas cenitales, 35 cm en las demás
    if (this.lineMesh) {
      const w = overhead ? Math.min(8, Math.max(0.35, cam.position.y * 0.0075)) : 0.35;
      if (Math.abs(w - this.lineW) > 0.12 * this.lineW) { this.lineW = w; this.writeLinePositions(); }
    }
    this.labels.visible = overhead && this.labelsOn !== false;
    if (this.labels.visible) {
      const s = Math.max(4, cam.position.y * 0.045);
      for (const sp of this.labels.children) sp.scale.set(2 * s, s, 1);
    }
    this.renderer.render(this.scene, cam);
  }
}
