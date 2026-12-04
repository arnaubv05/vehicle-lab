// Visor 3D del modelo importado (Three.js): órbita y zoom, suelo, flecha del flujo, plano de corte 2D con
// su contorno, y las capas del CFD 3D (presión en la superficie, planos de corte del campo y líneas de corriente).
// Ejes del túnel (X flujo, Y lateral, Z arriba) → Three (x, y arriba, z): (X, Z, −Y).

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const W2T = (x, y, z) => new THREE.Vector3(x, z, -y);

export class Viewer3D {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x07090d);
    this.camera = new THREE.PerspectiveCamera(40, 1, 0.01, 500);
    this.camera.position.set(-2, 1.2, 2.2);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;
    this.controls.addEventListener('change', () => this.requestRender());
    this.scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x1a1f28, 0.9));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-3, 5, 4);
    this.scene.add(sun);
    this.layers = new THREE.Group();
    this.scene.add(this.layers);
    this.dirty = true;
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }

  requestRender() { this.dirty = true; }

  resize() {
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 500;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  loop() {
    if (this.canvas.offsetParent !== null) {
      const moved = this.controls.update();
      if (moved || this.dirty) { this.renderer.render(this.scene, this.camera); this.dirty = false; }
    }
    requestAnimationFrame(this.loop);
  }

  /** Modelo en ejes del túnel (metros). Encuadra la cámara si `frame`. */
  setModel(model, frame = true) {
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); }
    const t = model.tris, n = t.length / 3;
    const pos = new Float32Array(t.length);
    for (let i = 0; i < n; i++) { pos[3 * i] = t[3 * i]; pos[3 * i + 1] = t[3 * i + 2]; pos[3 * i + 2] = -t[3 * i + 1]; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(t.length).fill(0.62), 3));
    g.computeVertexNormals();
    this.mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, metalness: 0.1, roughness: 0.55, side: THREE.DoubleSide, flatShading: true }));
    this.scene.add(this.mesh);
    this.model = model;
    this.buildEnvironment();
    if (frame) this.frame();
    this.requestRender();
  }

  buildEnvironment() {
    if (this.env) { this.scene.remove(this.env); this.env.traverse(o => { if (o.geometry) o.geometry.dispose(); }); }
    const d = this.model.dims, env = new THREE.Group();
    const size = Math.max(d.length, d.width) * 3;
    const grid = new THREE.GridHelper(size, 30, 0x3a4560, 0x1f2736);
    grid.position.set(d.length / 2, 0, 0);
    env.add(grid);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ color: 0x0d1016, transparent: true, opacity: 0.85 }));
    ground.rotation.x = -Math.PI / 2; ground.position.set(d.length / 2, -0.001, 0);
    env.add(ground);
    // flecha del flujo, delante del modelo
    const L = d.length;
    env.add(new THREE.ArrowHelper(new THREE.Vector3(1, 0, 0), W2T(-0.55 * L, 0, d.zMax * 0.6 + 0.02), 0.35 * L, 0x4fb3ff, 0.08 * L, 0.04 * L));
    this.env = env;
    this.scene.add(env);
  }

  frame() {
    const d = this.model.dims, c = W2T(d.length / 2, 0, (d.zMin + d.zMax) / 2), r = Math.hypot(d.length, d.width, d.zMax) * 1.25;
    this.controls.target.copy(c);
    this.camera.position.copy(c.clone().add(new THREE.Vector3(-0.9 * r, 0.55 * r, 1.1 * r)));
    this.camera.near = r / 200; this.camera.far = r * 40;
    this.camera.updateProjectionMatrix();
    this.requestRender();
  }

  /** Plano de corte 2D y su contorno (loops en coordenadas del plano, metros). */
  setSection(plane, pos, loops) {
    if (this.sec) { this.scene.remove(this.sec); this.sec.traverse(o => { if (o.geometry) o.geometry.dispose(); }); }
    if (!this.model || !plane) { this.sec = null; this.requestRender(); return; }
    const d = this.model.dims, g = new THREE.Group();
    const L = d.length * 1.5, x0 = -0.25 * d.length;
    const mat = new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false });
    let quad;
    if (plane === 'xz') {
      const H = d.zMax * 1.6;
      quad = new THREE.Mesh(new THREE.PlaneGeometry(L, H), mat);
      quad.position.copy(W2T(x0 + L / 2, pos, H / 2));
    } else {
      const Wd = d.width * 1.6;
      quad = new THREE.Mesh(new THREE.PlaneGeometry(L, Wd), mat);
      quad.rotation.x = -Math.PI / 2;
      quad.position.copy(W2T(x0 + L / 2, 0, pos));
    }
    g.add(quad);
    const lineMat = new THREE.LineBasicMaterial({ color: 0xffb347 });
    for (const l of loops || []) {
      const pts = l.pts.map(([u, v]) => (plane === 'xz' ? W2T(u, pos, v) : W2T(u, v, pos)));
      pts.push(pts[0]);
      g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), lineMat));
    }
    this.sec = g;
    this.scene.add(g);
    this.requestRender();
  }

  /** Colores por vértice del modelo (Float32Array RGB, uno por vértice de la sopa de triángulos). */
  setVertexColors(rgb) {
    if (!this.mesh) return;
    const c = this.mesh.geometry.attributes.color;
    if (rgb) c.array.set(rgb); else c.array.fill(0.62);
    c.needsUpdate = true;
    this.requestRender();
  }

  /** Capa de resultados (planos de corte del campo, líneas de corriente…): sustituye la anterior con ese nombre. */
  setLayer(name, obj) {
    const old = this.layers.getObjectByName(name);
    if (old) { this.layers.remove(old); old.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) { if (o.material.map) o.material.map.dispose(); o.material.dispose(); } }); }
    if (obj) { obj.name = name; this.layers.add(obj); }
    this.requestRender();
  }

  /** Plano texturizado con una imagen del campo (canvas) en el plano indicado del dominio 3D. */
  static slicePlane(canvas, plane, pos, box) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace; tex.magFilter = THREE.LinearFilter;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false });
    let m;
    if (plane === 'xz') { m = new THREE.Mesh(new THREE.PlaneGeometry(box.lx, box.lz), mat); m.position.copy(W2T(box.x0 + box.lx / 2, pos, box.z0 + box.lz / 2)); }
    else if (plane === 'xy') { m = new THREE.Mesh(new THREE.PlaneGeometry(box.lx, box.ly), mat); m.rotation.x = -Math.PI / 2; m.position.copy(W2T(box.x0 + box.lx / 2, box.y0 + box.ly / 2, pos)); }
    else { m = new THREE.Mesh(new THREE.PlaneGeometry(box.ly, box.lz), mat); m.rotation.y = Math.PI / 2; m.position.copy(W2T(pos, box.y0 + box.ly / 2, box.z0 + box.lz / 2)); }
    return m;
  }

  /** Líneas de corriente (listas de puntos del mundo) coloreadas por velocidad. */
  static streamlineObject(lines, colorOf) {
    const g = new THREE.Group();
    for (const ln of lines) {
      if (ln.length < 2) continue;
      const pos = new Float32Array(ln.length * 3), col = new Float32Array(ln.length * 3);
      ln.forEach((p, i) => { pos[3 * i] = p[0]; pos[3 * i + 1] = p[2]; pos[3 * i + 2] = -p[1]; const c = colorOf(p[3]); col[3 * i] = c[0]; col[3 * i + 1] = c[1]; col[3 * i + 2] = c[2]; });
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      g.add(new THREE.Line(geo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.85 })));
    }
    return g;
  }
}
