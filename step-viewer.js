import * as THREE from 'three';
import { OrbitControls } from './vendor/three/OrbitControls.js';
import { buildTopology, describe, measurePair, isSeam } from './inspect.js';
import { ViewCube } from './viewcube.js';

/* ======================================================================
   STEP parsing (runs in step-worker.js so the UI stays responsive)
   ====================================================================== */
let worker = null;
let seq = 0;
const pending = new Map();

function getWorker() {
  if (worker) return worker;
  worker = new Worker('step-worker.js');
  worker.onmessage = (e) => {
    const p = pending.get(e.data.id);
    if (!p) return;
    pending.delete(e.data.id);
    if (e.data.ok) p.resolve(e.data.meshes);
    else {
      p.reject(new Error(e.data.error));
      // OpenCascade can be left in a bad state after a failure: start fresh next time.
      if (pending.size === 0) { worker.terminate(); worker = null; }
    }
  };
  worker.onerror = (ev) => {
    ev.preventDefault();
    for (const p of pending.values()) p.reject(new Error(ev.message || 'The STEP reader crashed (file may be too large).'));
    pending.clear();
    worker.terminate();
    worker = null;
  };
  return worker;
}

/** Parse a STEP/IGES File into raw mesh data. */
export async function parseStepFile(file) {
  const buffer = await file.arrayBuffer();
  const ext = file.name.split('.').pop().toLowerCase();
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, buffer, ext }, [buffer]);
  });
}

/* ======================================================================
   Building three.js objects from parsed meshes
   ====================================================================== */
const DEFAULT_COLOR = new THREE.Color(0xb7c2d0);
const edgeMaterial = new THREE.LineBasicMaterial({ color: 0x1f2933 });

export function buildModel(meshes) {
  const group = new THREE.Group();
  let tris = 0;
  for (const m of meshes) {
    const geom = new THREE.BufferGeometry();
    geom.setAttribute('position', new THREE.BufferAttribute(m.position, 3));
    if (m.normal && m.normal.length === m.position.length) geom.setAttribute('normal', new THREE.BufferAttribute(m.normal, 3));
    geom.setIndex(new THREE.BufferAttribute(m.index, 1));
    if (!geom.getAttribute('normal')) geom.computeVertexNormals();
    tris += m.index.length / 3;

    const base = m.color ? new THREE.Color(m.color[0], m.color[1], m.color[2]) : DEFAULT_COLOR.clone();
    const faceColored = m.faces.some((f) => f[2]);
    if (faceColored) {
      const count = m.position.length / 3;
      const colors = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) { colors[i * 3] = base.r; colors[i * 3 + 1] = base.g; colors[i * 3 + 2] = base.b; }
      for (const [first, last, c] of m.faces) {
        if (!c) continue;
        for (let t = first; t <= last; t++) {
          for (let k = 0; k < 3; k++) {
            const vi = m.index[t * 3 + k];
            colors[vi * 3] = c[0]; colors[vi * 3 + 1] = c[1]; colors[vi * 3 + 2] = c[2];
          }
        }
      }
      geom.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }

    const material = new THREE.MeshPhongMaterial({
      color: faceColored ? 0xffffff : base,
      vertexColors: faceColored,
      side: THREE.DoubleSide,
      shininess: 30,
      specular: 0x1a1a1a,
      // Push faces back a little so the edge lines on them always win the depth test.
      polygonOffset: true, polygonOffsetFactor: 2, polygonOffsetUnits: 8,
    });
    const mesh = new THREE.Mesh(geom, material);
    mesh.name = m.name;
    mesh.userData.faces = m.faces;
    group.add(mesh);

    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geom, 25), edgeMaterial);
    edges.userData.isEdges = true;
    edges.raycast = () => {};
    group.add(edges);
  }
  const box = new THREE.Box3().setFromObject(group);
  return { group, box, stats: { tris, bodies: meshes.length }, view: null, topo: null };
}

export function disposeModel(model) {
  if (!model) return;
  model.group.traverse((o) => {
    if (o.geometry) o.geometry.dispose();
    if (o.material && o.material !== edgeMaterial) o.material.dispose();
  });
  model.group.removeFromParent();
  model.topo = null;
}

/* ======================================================================
   Mouse navigation schemes
   action(button, event) -> 'rotate' | 'pan' | 'zoom' | null
   ====================================================================== */
export const NAV_SCHEMES = {
  solidworks: {
    label: 'SolidWorks', orbit: 'free', reverseWheel: true,
    hint: 'Middle-drag: rotate · Ctrl+middle: pan · Shift+middle or wheel: zoom · double-middle-click: fit',
    action: (b, e) => (b !== 1 ? null : e.shiftKey ? 'zoom' : (e.ctrlKey || e.metaKey) ? 'pan' : 'rotate'),
  },
  fusion: {
    label: 'Fusion 360', orbit: 'free', reverseWheel: false,
    hint: 'Middle-drag: pan · Shift+middle: orbit · wheel: zoom · double-middle-click: fit',
    action: (b, e) => (b !== 1 ? null : e.shiftKey ? 'rotate' : 'pan'),
  },
  tinkercad: {
    label: 'Tinkercad', orbit: 'turntable', reverseWheel: false,
    hint: 'Right-drag: orbit · Shift+right or middle-drag: pan · wheel: zoom',
    action: (b, e) => (b === 2 ? (e.shiftKey ? 'pan' : 'rotate') : b === 1 ? 'pan' : b === 0 && (e.ctrlKey || e.metaKey) ? 'rotate' : null),
  },
  simple: {
    label: 'Viewer (left drag)', orbit: 'turntable', reverseWheel: false,
    hint: 'Left-drag: rotate · right or middle-drag: pan · wheel: zoom',
    action: (b, e) => (b === 0 ? (e.shiftKey || e.ctrlKey ? 'pan' : 'rotate') : b === 1 || b === 2 ? 'pan' : null),
  },
};

/* ======================================================================
   Viewer
   ====================================================================== */
// View directions defined for a Z-up model: [direction from target to camera, camera up]
const VIEWS = {
  iso:    [[1, -1, 1], [0, 0, 1]],
  front:  [[0, -1, 0], [0, 0, 1]],
  back:   [[0, 1, 0], [0, 0, 1]],
  left:   [[-1, 0, 0], [0, 0, 1]],
  right:  [[1, 0, 0], [0, 0, 1]],
  top:    [[0, 0, 1], [0, 1, 0]],
  bottom: [[0, 0, -1], [0, -1, 0]],
};

const SEL_COLORS = ['#2f7cf6', '#d63adf'];
const HOVER_COLOR = '#5aa9ff';

export class StepViewer {
  constructor({ host, overlay, info, panel, onInspectClose }) {
    this.host = host;
    this.overlay = overlay;
    this.info = info;
    this.panel = panel;
    this.onInspectClose = onInspectClose || (() => {});
    this.model = null;
    this.upAxis = 'z';
    this.showEdges = true;
    this.nav = 'solidworks';
    this.reverseWheel = true;
    this.inspecting = false;
    this.sel = [];
    this.hover = null;
    this.halfHeight = 1;

    this.renderer = new THREE.WebGLRenderer({ antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    host.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 1000);
    this.scene.add(this.camera);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x80858f, 1.5));
    const head = new THREE.DirectionalLight(0xffffff, 1.7);
    head.position.set(0.4, 0.7, 1);
    this.camera.add(head);
    head.target.position.set(0, 0, -1);
    this.camera.add(head.target);

    // OrbitControls does pan and zoom; rotation is our own (free or turntable, about the model's up axis).
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.screenSpacePanning = true;
    this.controls.zoomToCursor = true;
    this.controls.zoomSpeed = 1.4;
    this.controls.enableRotate = false;
    this.controls.mouseButtons = { LEFT: -1, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.controls.addEventListener('change', () => this.requestRender());
    const zoomScale = this.controls._getZoomScale.bind(this.controls);
    this.controls._getZoomScale = (d) => { const s = zoomScale(d); return this._wheelFlip ? 1 / s : s; };

    // Face highlight meshes: hover, selection 1, selection 2
    const hlMat = (color, opacity) => new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.hl = [hlMat(HOVER_COLOR, 0.3), hlMat(SEL_COLORS[0], 0.55), hlMat(SEL_COLORS[1], 0.55)].map((m) => {
      const mesh = new THREE.Mesh(new THREE.BufferGeometry(), m);
      mesh.visible = false;
      mesh.renderOrder = 5;
      mesh.raycast = () => {};
      this.scene.add(mesh);
      return mesh;
    });

    this.raycaster = new THREE.Raycaster();
    const canvas = this.renderer.domElement;

    // Decide what each mouse button does before OrbitControls sees the event.
    canvas.addEventListener('pointerdown', (e) => {
      if (e.pointerType !== 'mouse') return;
      const act = NAV_SCHEMES[this.nav].action(e.button, e);
      const key = ['LEFT', 'MIDDLE', 'RIGHT'][e.button];
      const mod = e.ctrlKey || e.metaKey || e.shiftKey; // OrbitControls swaps pan/rotate when these are held
      let m = -1;
      if (act === 'pan') m = mod ? THREE.MOUSE.ROTATE : THREE.MOUSE.PAN;
      else if (act === 'zoom') m = THREE.MOUSE.DOLLY;
      if (key) this.controls.mouseButtons[key] = m;
      if (act === 'rotate') this.startRotate(e);
    }, true);
    canvas.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
    canvas.addEventListener('wheel', () => {
      if (!this.reverseWheel) return;
      this._wheelFlip = true;
      setTimeout(() => { this._wheelFlip = false; }, 0);
    }, { capture: true, passive: true });

    let down = null, lastMiddle = 0;
    canvas.addEventListener('pointerdown', (e) => { down = { x: e.clientX, y: e.clientY, b: e.button }; });
    canvas.addEventListener('pointerup', (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      const b = down.b; down = null;
      if (moved >= 5) return;
      if (b === 0 && this.inspecting) this.select(this.pickAt(e.clientX, e.clientY));
      if (b === 1) {
        const now = performance.now();
        if (now - lastMiddle < 400) { this.fit(); lastMiddle = 0; } else lastMiddle = now;
      }
    });
    canvas.addEventListener('dblclick', (e) => { if (!this.inspecting) this.centerOn(e); });
    canvas.addEventListener('pointermove', (e) => {
      if (!this.inspecting || e.buttons) return;
      this._hoverAt = [e.clientX, e.clientY];
      if (this._hoverRaf) return;
      this._hoverRaf = requestAnimationFrame(() => {
        this._hoverRaf = 0;
        const h = this.pickAt(...this._hoverAt);
        if (!sameSel(h, this.hover)) { this.hover = h; this.updateHighlights(); }
      });
    });
    canvas.addEventListener('pointerleave', () => { if (this.hover) { this.hover = null; this.updateHighlights(); } });

    panel.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]');
      if (!b) return;
      if (b.dataset.act === 'close') this.onInspectClose();
      else if (b.dataset.act === 'clear') this.select(null);
      else if (b.dataset.act === 'look') this.lookAtSel(+b.dataset.i);
      else if (b.dataset.act === 'copy') {
        navigator.clipboard?.writeText(b.dataset.v).catch(() => {});
        b.classList.add('copied');
        setTimeout(() => b.classList.remove('copied'), 700);
      }
    });

    this.cube = new ViewCube({ host: host.parentElement, viewer: this });
    this.cube.setVisible(false);

    new ResizeObserver(() => this.resize()).observe(host);
    this.resize();
  }

  navTurntable() { return NAV_SCHEMES[this.nav].orbit === 'turntable'; }

  /* ---------- rendering ---------- */
  requestRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = 0;
      this.renderer.render(this.scene, this.camera);
      this.updateOverlay();
      if (this.model) this.cube.sync(this.camera, this.controls.target, this.upAxis);
    });
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this.applyFrustum();
    this.requestRender();
  }

  applyFrustum() {
    const w = this.host.clientWidth || 1, h = this.host.clientHeight || 1;
    const aspect = w / h;
    this.camera.left = -this.halfHeight * aspect;
    this.camera.right = this.halfHeight * aspect;
    this.camera.top = this.halfHeight;
    this.camera.bottom = -this.halfHeight;
    this.camera.updateProjectionMatrix();
  }

  setTheme(bg, dark) {
    this.renderer.setClearColor(new THREE.Color(bg));
    edgeMaterial.color.set(dark ? 0x0a0c0f : 0x1f2933);
    this.cube.setTheme(dark);
    this.requestRender();
  }

  setNavigation(scheme, reverseWheel) {
    if (NAV_SCHEMES[scheme]) this.nav = scheme;
    this.reverseWheel = !!reverseWheel;
  }

  /* ---------- model ---------- */
  setModel(model) {
    if (this.model === model) { this.requestRender(); return; }
    if (this.model) {
      this.model.view = this.getViewState();
      this.model.group.removeFromParent();
    }
    this.model = model;
    this.cube.setVisible(!!model);
    this.sel = [];
    this.hover = null;
    if (model) {
      this.scene.add(model.group);
      this.applyEdges();
      const v = model.view;
      if (v && v.upAxis === this.upAxis && v.refit) {
        // Reloaded model of a different size: same direction, fitted to the new model.
        this.fitTo(v.pos.clone().sub(v.target).normalize(), v.up.clone());
        model.view = null;
      } else if (v && v.upAxis === this.upAxis) this.setViewState(v);
      else this.setView('iso');
    }
    this.updateInfo();
    this.updateHighlights();
    if (this.inspecting) this.prepareInspect();
    this.requestRender();
  }

  updateInfo() {
    if (!this.model) { this.info.innerHTML = ''; return; }
    const s = this.model.box.getSize(new THREE.Vector3());
    const f = (v) => fmt(v);
    const tris = this.model.stats.tris;
    this.info.innerHTML =
      `<span class="ax">X</span> <b>${f(s.x)}</b> <span class="ax">Y</span> <b>${f(s.y)}</b> <span class="ax">Z</span> <b>${f(s.z)}</b> mm` +
      `<span class="ax">· ${this.model.stats.bodies} bod${this.model.stats.bodies === 1 ? 'y' : 'ies'} · ${tris >= 1000 ? Math.round(tris / 1000) + 'k' : tris} tris</span>`;
  }

  setEdges(on) { this.showEdges = on; this.applyEdges(); this.requestRender(); }
  applyEdges() {
    if (!this.model) return;
    this.model.group.traverse((o) => { if (o.userData.isEdges) o.visible = this.showEdges; });
  }

  setUpAxis(axis) { this.upAxis = axis; if (this.model) this.setView('iso'); }

  /* ---------- camera ---------- */
  toWorld(v) {
    // Views are defined for Z-up; for Y-up models map (x, y, z) -> (x, z, -y).
    return this.upAxis === 'y' ? new THREE.Vector3(v[0], v[2], -v[1]) : new THREE.Vector3(v[0], v[1], v[2]);
  }

  setView(name, animate = false) {
    if (!this.model) return;
    const [dir, up] = VIEWS[name] || VIEWS.iso;
    if (animate) this.lookFrom(this.toWorld(dir).normalize(), this.toWorld(up));
    else this.fitTo(this.toWorld(dir).normalize(), this.toWorld(up));
  }

  /** Turn smoothly to look from direction `dir` (towards the model) with `up` pointing up, fitting the model. */
  lookFrom(dir, up) {
    if (!this.model) return;
    const cam = this.camera;
    const snap = () => ({
      q: cam.quaternion.clone(), target: this.controls.target.clone(),
      dist: cam.position.distanceTo(this.controls.target), half: this.halfHeight / cam.zoom,
    });
    const a = snap();
    this.fitTo(dir.clone().normalize(), up.clone());
    const b = snap();
    cancelAnimationFrame(this._anim);
    const t0 = performance.now(), D = 380;
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / D);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      const q = a.q.clone().slerp(b.q, e);
      const target = a.target.clone().lerp(b.target, e);
      cam.quaternion.copy(q);
      cam.up.set(0, 1, 0).applyQuaternion(q);
      cam.position.copy(target).add(new THREE.Vector3(0, 0, 1).applyQuaternion(q).multiplyScalar(a.dist + (b.dist - a.dist) * e));
      cam.zoom = 1;
      this.halfHeight = a.half + (b.half - a.half) * e;
      this.applyFrustum();
      this.controls.target.copy(target);
      cam.updateMatrixWorld();
      this.requestRender();
      if (k < 1) this._anim = requestAnimationFrame(step);
      else this.controls.update();
    };
    step();
  }

  fit() {
    if (!this.model) return;
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.fitTo(dir, this.camera.up.clone());
  }

  fitTo(dir, up) {
    const box = this.model.box;
    const center = box.getCenter(new THREE.Vector3());
    const r = Math.max(box.getSize(new THREE.Vector3()).length() / 2, 1e-3);
    const cam = this.camera;
    // Keep "up" perpendicular to the view direction.
    const u = up.clone().addScaledVector(dir, -up.dot(dir));
    if (u.lengthSq() < 1e-8) {
      const alt = Math.abs(dir.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(0, 1, 0);
      u.copy(alt).addScaledVector(dir, -alt.dot(dir));
    }
    cam.up.copy(u.normalize());
    cam.position.copy(center).addScaledVector(dir, r * 4);
    cam.lookAt(center);
    cam.near = r * 0.01;
    cam.far = r * 10;
    cam.zoom = 1;
    cam.updateMatrixWorld();

    // Tight fit: project the 8 box corners into camera space.
    const inv = cam.matrixWorldInverse;
    let maxX = 0, maxY = 0;
    const c = new THREE.Vector3(), cc = center.clone().applyMatrix4(inv);
    for (let i = 0; i < 8; i++) {
      c.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).applyMatrix4(inv);
      maxX = Math.max(maxX, Math.abs(c.x - cc.x));
      maxY = Math.max(maxY, Math.abs(c.y - cc.y));
    }
    const aspect = (this.host.clientWidth || 1) / (this.host.clientHeight || 1);
    this.halfHeight = Math.max(maxY, maxX / aspect, 1e-3) * 1.15;
    this.applyFrustum();
    this.controls.target.copy(center);
    this.controls.update();
    this.requestRender();
  }

  startRotate(e) {
    let x = e.clientX, y = e.clientY;
    const move = (ev) => {
      const dx = ev.clientX - x, dy = ev.clientY - y;
      x = ev.clientX; y = ev.clientY;
      const k = (Math.PI * 1.2) / (this.host.clientHeight || 600);
      this.rotateView(-dx * k, -dy * k, NAV_SCHEMES[this.nav].orbit === 'turntable');
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }

  /** Orbit around the target: yaw about the screen (or model) up axis, pitch about the screen right axis. */
  rotateView(yaw, pitch, turntable = false) {
    if (!this.model) return;
    const cam = this.camera, t = this.controls.target;
    cam.updateMatrixWorld();
    const el = cam.matrixWorld.elements;
    const right = new THREE.Vector3(el[0], el[1], el[2]).normalize();
    const up = new THREE.Vector3(el[4], el[5], el[6]).normalize();
    let yawAxis = up;
    if (turntable) {
      const w = this.toWorld([0, 0, 1]);
      yawAxis = up.dot(w) < 0 ? w.negate() : w;
    }
    const q = new THREE.Quaternion().setFromAxisAngle(yawAxis, yaw)
      .multiply(new THREE.Quaternion().setFromAxisAngle(right, pitch));
    const off = cam.position.clone().sub(t).applyQuaternion(q);
    cam.up.copy(up).applyQuaternion(q);
    cam.position.copy(t).add(off);
    cam.lookAt(t);
    this.requestRender();
  }

  lookAlong(dir) {
    if (!this.model) return;
    const cur = this.camera.position.clone().sub(this.controls.target).normalize();
    const d = dir.clone().normalize();
    if (d.dot(cur) < 0) d.negate(); // look at the side that faces us
    this.lookFrom(d, this.camera.up.clone());
  }

  centerOn(e) {
    const hit = this.hitTest(e);
    if (!hit) return;
    const delta = hit.point.clone().sub(this.controls.target);
    this.controls.target.add(delta);
    this.camera.position.add(delta);
    this.controls.update();
  }

  getViewState() {
    return {
      upAxis: this.upAxis,
      pos: this.camera.position.clone(), target: this.controls.target.clone(),
      up: this.camera.up.clone(), zoom: this.camera.zoom, half: this.halfHeight,
      near: this.camera.near, far: this.camera.far,
    };
  }

  setViewState(v) {
    this.camera.up.copy(v.up);
    this.camera.position.copy(v.pos);
    this.camera.zoom = v.zoom;
    this.camera.near = v.near; this.camera.far = v.far;
    this.halfHeight = v.half;
    this.applyFrustum();
    this.controls.target.copy(v.target);
    this.controls.update();
  }

  /* ---------- inspect ---------- */
  setInspecting(on) {
    this.inspecting = on;
    this.sel = [];
    this.hover = null;
    this.panel.hidden = !on;
    if (on) this.prepareInspect();
    this.updateHighlights();
  }

  prepareInspect() {
    if (!this.model || this.model.topo) { this.renderPanel(); return; }
    this.panel.innerHTML = '<div class="ip-head"><b>Inspect</b></div><div class="ip-hint"><span class="spin"></span> Reading faces and edges…</div>';
    const model = this.model;
    setTimeout(() => {
      if (!model.topo) model.topo = buildTopology(model);
      if (this.model === model) this.renderPanel();
    }, 30);
  }

  clearSelection() { this.select(null); }

  hitTest(e) {
    if (!this.model) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const meshes = this.model.group.children.filter((o) => o.isMesh);
    const hits = this.raycaster.intersectObjects(meshes, false);
    return hits[0] || null;
  }

  /** What is under the cursor: a vertex, an edge (within a few pixels) or a face. */
  pickAt(clientX, clientY) {
    const topo = this.model?.topo;
    if (!topo) return null;
    const hit = this.hitTest({ clientX, clientY });
    if (!hit) return null;
    const mi = topo.meshInfo.get(hit.object);
    const fid = mi ? mi.triFace[hit.faceIndex] : -1;
    if (fid == null || fid < 0) return null;
    const face = topo.faces[fid];
    const rect = this.renderer.domElement.getBoundingClientRect();
    const mx = clientX - rect.left, my = clientY - rect.top;

    let best = null, bd = 9;
    const edges = face.edges.filter((e) => !isSeam(topo, e));
    for (const e of edges) for (const v of e.verts) {
      const s = this.toScreen(v.p);
      const d = Math.hypot(s.x - mx, s.y - my);
      if (d < bd) { bd = d; best = { kind: 'vertex', ref: v }; }
    }
    if (best) return best;
    bd = 5;
    for (const e of edges) {
      let prev = this.toScreen(e.pts[0]);
      for (let i = 1; i < e.pts.length; i++) {
        const s = this.toScreen(e.pts[i]);
        const d = distToSeg2(mx, my, prev, s);
        if (d < bd) { bd = d; best = { kind: 'edge', ref: e }; }
        prev = s;
      }
    }
    return best || { kind: 'face', ref: face };
  }

  select(h) {
    if (!h) this.sel = [];
    else {
      const i = this.sel.findIndex((s) => s.ref === h.ref);
      if (i >= 0) this.sel.splice(i, 1);
      else {
        if (this.sel.length >= 2) this.sel = [];
        this.sel.push(h);
      }
    }
    this.updateHighlights();
    this.renderPanel();
  }

  lookAtSel(i) {
    const s = this.sel[i];
    if (!s || !this.model?.topo) return;
    const d = describe(this.model.topo, s);
    const dir = d.normal || d.axis || d.dir;
    if (dir) this.lookAlong(dir);
  }

  /** SolidWorks "Normal to" (Ctrl+8): look straight at the selected face / along the hole axis. */
  normalToSelection() {
    for (let i = 0; i < this.sel.length; i++) {
      const d = describe(this.model.topo, this.sel[i]);
      if (d.normal || d.axis) { this.lookAtSel(i); return true; }
    }
    return false;
  }

  updateHighlights() {
    const setFace = (mesh, s) => {
      const face = s && s.kind === 'face' ? s.ref : null;
      if (mesh.userData.face === face) { mesh.visible = !!face; return; }
      mesh.userData.face = face;
      mesh.geometry.dispose();
      const faces = face ? (this.model?.topo ? describe(this.model.topo, s).group || [face] : [face]) : [];
      mesh.geometry = faces.length ? mergeFaceGeometry(faces) : new THREE.BufferGeometry();
      mesh.visible = !!face;
    };
    const hov = this.hover && !this.sel.some((s) => s.ref === this.hover.ref) ? this.hover : null;
    setFace(this.hl[0], hov);
    setFace(this.hl[1], this.sel[0]);
    setFace(this.hl[2], this.sel[1]);
    this.renderer.domElement.style.cursor = this.inspecting ? (this.hover ? 'pointer' : 'crosshair') : '';
    this.requestRender();
  }

  renderPanel() {
    if (!this.inspecting) return;
    const topo = this.model?.topo;
    let html = '<div class="ip-head"><b>Inspect</b>' +
      (this.sel.length ? '<button data-act="clear" title="Clear selection (Esc)">Clear</button>' : '') +
      '<button data-act="close" class="ip-x" title="Close (M)">×</button></div>';
    if (!this.model) html += '<div class="ip-hint">No model loaded.</div>';
    else if (!this.sel.length) {
      html += '<div class="ip-hint">Click a <b>face</b>, <b>edge</b> or <b>corner</b> to see its size.<br>' +
        'Click a second one to measure between them.<br><span class="muted">Click a value to copy it · Esc clears</span></div>';
    } else {
      const two = this.sel.length === 2;
      this.sel.forEach((s, i) => {
        const d = describe(topo, s);
        const { title, rows } = entityRows(d);
        const canLook = d.normal || d.axis;
        html += `<div class="ip-sel"><span class="ip-chip" style="background:${SEL_COLORS[i]}">${i + 1}</span><b>${title}</b>` +
          (canLook ? `<button data-act="look" data-i="${i}" title="Look straight at it (Ctrl+8)">Look at</button>` : '') + '</div>';
        // With two picks, keep each one to its main value so the results stay in view.
        html += rowsHtml(two ? rows.slice(0, 1) : rows);
      });
      if (this.sel.length === 2) {
        const m = measurePair(topo, this.sel[0], this.sel[1]);
        this.pair = m;
        html += '<div class="ip-sub">Between 1 and 2</div>';
        const rows = m.rows.map(([l, v, u]) => [l, v, u]);
        const dl = m.delta;
        rows.splice(1, 0, ['ΔX ΔY ΔZ', `${fmt(Math.abs(dl.x))}, ${fmt(Math.abs(dl.y))}, ${fmt(Math.abs(dl.z))}`, '']);
        html += rowsHtml(rows);
      }
    }
    if (this.sel.length !== 2) this.pair = null;
    this.panel.innerHTML = html;
    this.requestRender();
  }

  toScreen(v) {
    const p = v.clone().project(this.camera);
    return { x: (p.x + 1) / 2 * this.host.clientWidth, y: (1 - p.y) / 2 * this.host.clientHeight };
  }

  /** Edges, corners and the distance line are drawn as an SVG overlay (thick lines, always on top). */
  updateOverlay() {
    if (!this.inspecting || (!this.sel.length && !this.hover)) {
      if (this.overlay.firstChild) this.overlay.innerHTML = '';
      return;
    }
    const w = this.host.clientWidth, h = this.host.clientHeight;
    let svg = `<svg width="${w}" height="${h}">`;
    let labels = '';
    const draw = (s, color, width) => {
      if (s.kind === 'edge') {
        const group = describe(this.model.topo, s).group || [s.ref];
        for (const e of group) {
          const pts = e.pts.map((p) => { const q = this.toScreen(p); return q.x.toFixed(1) + ',' + q.y.toFixed(1); }).join(' ');
          svg += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
        }
      } else if (s.kind === 'vertex') {
        const q = this.toScreen(s.ref.p);
        svg += `<circle cx="${q.x}" cy="${q.y}" r="5.5" fill="${color}" stroke="#fff" stroke-width="2"/>`;
      }
    };
    if (this.hover && !this.sel.some((s) => s.ref === this.hover.ref)) draw(this.hover, HOVER_COLOR, 3);
    this.sel.forEach((s, i) => draw(s, SEL_COLORS[i], 4));
    if (this.pair) {
      const { a, b, d, label } = this.pair.line;
      const A = this.toScreen(a), B = this.toScreen(b);
      if (d > 1e-9) {
        svg += `<line x1="${A.x}" y1="${A.y}" x2="${B.x}" y2="${B.y}" stroke="#ff3b6b" stroke-width="2" stroke-dasharray="6 4"/>`;
        svg += `<circle cx="${A.x}" cy="${A.y}" r="3.5" fill="#ff3b6b"/><circle cx="${B.x}" cy="${B.y}" r="3.5" fill="#ff3b6b"/>`;
      }
      labels += `<div class="m-label" style="left:${(A.x + B.x) / 2}px;top:${(A.y + B.y) / 2}px"><b>${fmt(d)} mm</b><span>${label}</span></div>`;
    }
    this.overlay.innerHTML = svg + '</svg>' + labels;
  }
}

/* ---------- helpers ---------- */
function sameSel(a, b) { return (!a && !b) || (a && b && a.ref === b.ref); }

function distToSeg2(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const L = dx * dx + dy * dy;
  let t = L ? ((px - a.x) * dx + (py - a.y) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

function mergeFaceGeometry(faces) {
  const n = faces.reduce((a, f) => a + f.last - f.first + 1, 0);
  const arr = new Float32Array(n * 9);
  let o = 0;
  for (const face of faces) {
    const pos = face.mesh.geometry.getAttribute('position');
    const idx = face.mesh.geometry.index.array;
    for (let t = face.first; t <= face.last; t++) {
      for (let k = 0; k < 3; k++) {
        const vi = idx[t * 3 + k];
        arr[o++] = pos.getX(vi); arr[o++] = pos.getY(vi); arr[o++] = pos.getZ(vi);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(arr, 3));
  return g;
}

function dirLabel(v) {
  const axes = [['X', v.x], ['Y', v.y], ['Z', v.z]];
  for (const [n, c] of axes) if (Math.abs(c) > 0.99995) return n;
  return `${v.x.toFixed(3)}, ${v.y.toFixed(3)}, ${v.z.toFixed(3)}`;
}
const xyz = (p) => `${fmt(p.x)}, ${fmt(p.y)}, ${fmt(p.z)}`;
const deg = (r) => THREE.MathUtils.radToDeg(r);

function entityRows(d) {
  switch (d.type) {
    case 'vertex':
      return { title: 'Corner', rows: [['X', d.p.x, 'mm'], ['Y', d.p.y, 'mm'], ['Z', d.p.z, 'mm']] };
    case 'line': {
      const al = dirLabel(d.dir);
      return { title: 'Straight edge', rows: [['Length', d.length, 'mm'], ['Direction', al.length === 1 ? 'along ' + al : al, '']] };
    }
    case 'circle':
      return { title: 'Circular edge', rows: [['Diameter', d.r * 2, 'mm', 'Ø'], ['Radius', d.r, 'mm'], ['Center', xyz(d.center), ''], ['Axis', dirLabel(d.normal), '']] };
    case 'arc':
      return { title: 'Arc edge', rows: [['Radius', d.r, 'mm', 'R'], ['Diameter', d.r * 2, 'mm'], ['Angle', deg(d.angle), '°'], ['Arc length', d.length, 'mm'], ['Center', xyz(d.center), '']] };
    case 'curve':
      return { title: 'Curved edge', rows: [['Length', d.length, 'mm']] };
    case 'plane': {
      const al = dirLabel(d.normal);
      const rows = [['Area', d.area, 'mm²'], ['Normal', al, '']];
      if (al.length === 1) rows.push([`Position (${al})`, d.point[al.toLowerCase()], 'mm']);
      return { title: 'Flat face', rows };
    }
    case 'cylinder': {
      const full = d.coverage > Math.PI * 2 - 0.05;
      const title = full ? (d.inner ? 'Hole (cylindrical)' : 'Cylinder') : (d.inner ? 'Concave round face' : 'Rounded face');
      const rows = full
        ? [['Diameter', d.r * 2, 'mm', 'Ø'], ['Radius', d.r, 'mm']]
        : [['Radius', d.r, 'mm', 'R'], ['Diameter', d.r * 2, 'mm'], ['Sweep angle', deg(d.coverage), '°']];
      rows.push([full && d.inner ? 'Depth (length)' : 'Length along axis', d.length, 'mm'], ['Axis', dirLabel(d.axis), ''], ['Axis through', xyz(d.origin), '']);
      return { title, rows };
    }
    case 'cone':
      return {
        title: 'Conical face (countersink / chamfer)',
        rows: [['Included angle', deg(d.halfAngle) * 2, '°'], ['Large Ø', d.rMax * 2, 'mm', 'Ø'], ['Small Ø', d.rMin * 2, 'mm', 'Ø'],
          ['Depth along axis', d.length, 'mm'], ['Axis', dirLabel(d.axis), '']],
      };
    case 'sphere':
      return { title: 'Spherical face', rows: [['Diameter', d.r * 2, 'mm', 'Ø'], ['Radius', d.r, 'mm'], ['Center', xyz(d.center), '']] };
    default:
      return { title: 'Surface', rows: [['Area', d.area, 'mm²']] };
  }
}

function rowsHtml(rows) {
  let h = '<div class="ip-rows">';
  rows.forEach(([label, v, unit, prefix], i) => {
    const text = typeof v === 'number' ? (unit === '°' ? v.toFixed(2) : unit === 'mm²' ? fmtArea(v) : fmt(v)) : v;
    const shown = (prefix ? prefix + ' ' : '') + text + (unit && unit !== '°' ? ' ' + unit : unit);
    h += `<div class="ip-row${i === 0 ? ' main' : ''}"><span>${label}</span><b data-act="copy" data-v="${esc(String(text))}" title="Click to copy">${esc(shown)}</b></div>`;
  });
  return h + '</div>';
}

const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function fmt(v) {
  const a = Math.abs(v);
  if (a < 5e-4) return '0';
  return a >= 1000 ? v.toFixed(1) : a >= 1 ? v.toFixed(2) : v.toFixed(3);
}
function fmtArea(v) { return v >= 100 ? v.toFixed(1) : v.toFixed(2); }
