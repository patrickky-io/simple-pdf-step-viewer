/* Orientation cube (ViewCube) shown in the corner of the 3D view.
   It turns with the model; click a face, edge or corner to look from there,
   drag it to orbit. Faces are labelled for a Z-up part (FRONT looks along +Y). */
import * as THREE from 'three';

// [face normal, text up] in Z-up model space, matching the standard views.
const FACES = [
  ['FRONT', [0, -1, 0], [0, 0, 1]],
  ['BACK', [0, 1, 0], [0, 0, 1]],
  ['LEFT', [-1, 0, 0], [0, 0, 1]],
  ['RIGHT', [1, 0, 0], [0, 0, 1]],
  ['TOP', [0, 0, 1], [0, 1, 0]],
  ['BOTTOM', [0, 0, -1], [0, -1, 0]],
];
const EDGE = 0.22; // share of a face (from its border) that picks an edge or corner

export class ViewCube {
  constructor({ host, viewer }) {
    this.viewer = viewer;
    this.el = document.createElement('div');
    this.el.className = 'view-cube';
    this.el.innerHTML = '<button class="vc-home" title="Home view (isometric)">' +
      '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7"/><path d="M6 10v9h12v-9"/></svg></button>';
    host.appendChild(this.el);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.size = 116;
    this.renderer.setSize(this.size, this.size);
    this.el.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1.22, 1.22, 1.22, -1.22, 0.1, 10);
    this.scene.add(new THREE.AmbientLight(0xffffff, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 0.9);
    sun.position.set(1, -2, 3);
    this.scene.add(sun);

    this.root = new THREE.Group(); // mapped to the model's up axis
    this.scene.add(this.root);
    this.faces = [];
    this.dark = false;
    for (const [label, n, up] of FACES) {
      const mat = new THREE.MeshLambertMaterial({ map: this.faceTexture(label) });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      const N = new THREE.Vector3(...n), U = new THREE.Vector3(...up), R = new THREE.Vector3().crossVectors(U, N);
      m.matrix.makeBasis(R, U, N).setPosition(N.clone().multiplyScalar(0.5));
      m.matrixAutoUpdate = false;
      m.userData = { label, n: N, up: U, right: R };
      this.root.add(m);
      this.faces.push(m);
    }
    // Cube outline
    const box = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)),
      new THREE.LineBasicMaterial({ color: 0x5b6573 }));
    this.outline = box;
    this.root.add(box);
    // Axis triad from the back-bottom-left corner: X red, Y green, Z blue
    this.root.add(this.axis([1, 0, 0], 0xe5484d, 'X'), this.axis([0, 1, 0], 0x30a46c, 'Y'), this.axis([0, 0, 1], 0x3e7bfa, 'Z'));

    // Hover highlight (a quad over the face, edge or corner zone)
    this.hl = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ color: 0x3e7bfa, transparent: true, opacity: 0.45, depthTest: false, side: THREE.DoubleSide }));
    this.hl.matrixAutoUpdate = false;
    this.hl.visible = false;
    this.hl.renderOrder = 5;
    this.root.add(this.hl);

    this.ray = new THREE.Raycaster();
    const c = this.renderer.domElement;
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      drag = { x: e.clientX, y: e.clientY, moved: false };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        drag.moved = true;
        drag.x = e.clientX; drag.y = e.clientY;
        this.viewer.rotateView(-dx * 0.012, -dy * 0.012, this.viewer.navTurntable());
        this.setHover(null);
        return;
      }
      this.setHover(this.zoneAt(e));
    });
    c.addEventListener('pointerup', (e) => {
      const d = drag; drag = null;
      if (d && !d.moved) {
        const z = this.zoneAt(e);
        if (z) this.viewer.lookFrom(this.toWorldDir(z.dir), this.toWorldDir(z.up));
      }
    });
    c.addEventListener('pointerleave', () => { if (!drag) this.setHover(null); });
    this.el.querySelector('.vc-home').onclick = () => this.viewer.setView('iso', true);
  }

  axis(dir, color, label) {
    const g = new THREE.Group();
    const o = new THREE.Vector3(-0.5, -0.5, -0.5);
    const d = new THREE.Vector3(...dir);
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([o, o.clone().addScaledVector(d, 1.25)]),
      new THREE.LineBasicMaterial({ color, depthTest: false }));
    line.renderOrder = 6;
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.letterTexture(label, color), depthTest: false }));
    sprite.position.copy(o).addScaledVector(d, 1.42);
    sprite.scale.setScalar(0.28);
    sprite.renderOrder = 7;
    g.add(line, sprite);
    return g;
  }

  faceTexture(label) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    t.userData.draw = (dark) => {
      const g = cv.getContext('2d');
      g.fillStyle = dark ? '#47505d' : '#dfe5ec';
      g.fillRect(0, 0, 128, 128);
      g.strokeStyle = dark ? '#66707e' : '#a9b3bf';
      g.lineWidth = 3;
      g.strokeRect(1.5, 1.5, 125, 125);
      g.fillStyle = dark ? '#f1f4f8' : '#18202a';
      g.font = `700 ${label.length > 5 ? 22 : 25}px Segoe UI, system-ui, sans-serif`;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(label, 64, 66);
      t.needsUpdate = true;
    };
    t.userData.draw(false);
    return t;
  }

  letterTexture(ch, color) {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 64;
    const g = cv.getContext('2d');
    g.fillStyle = '#' + new THREE.Color(color).getHexString();
    g.font = '700 44px Segoe UI, system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(ch, 32, 34);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  setTheme(dark) {
    this.dark = dark;
    for (const f of this.faces) f.material.map.userData.draw(dark);
    this.outline.material.color.set(dark ? 0x7a8594 : 0x5b6573);
    this.render();
  }

  // Cube space is Z-up; a Y-up model maps (x, y, z) -> (x, z, -y), as the main view does.
  toWorldDir(v) { return this.viewer.toWorld([v.x, v.y, v.z]).normalize(); }

  /** Which face / edge / corner is under the pointer: { dir, up, face, u, v }. */
  zoneAt(e) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.ray.setFromCamera(ndc, this.camera);
    const hit = this.ray.intersectObjects(this.faces, false)[0];
    if (!hit) return null;
    const f = hit.object.userData;
    const p = this.root.worldToLocal(hit.point.clone());
    const u = p.dot(f.right), v = p.dot(f.up);
    const su = u > 0.5 - EDGE ? 1 : u < -0.5 + EDGE ? -1 : 0;
    const sv = v > 0.5 - EDGE ? 1 : v < -0.5 + EDGE ? -1 : 0;
    const dir = f.n.clone().addScaledVector(f.right, su).addScaledVector(f.up, sv).normalize();
    // Keep the model's up axis up, unless looking straight along it.
    const zUp = new THREE.Vector3(0, 0, 1);
    const up = Math.abs(dir.z) > 0.99 ? f.up.clone() : zUp;
    return { dir, up, face: f, su, sv };
  }

  setHover(z) {
    const key = z ? `${z.face.label}${z.su}${z.sv}` : '';
    if (key === this._hoverKey) return;
    this._hoverKey = key;
    this.renderer.domElement.style.cursor = z ? 'pointer' : 'grab';
    if (!z) { this.hl.visible = false; this.render(); return; }
    const f = z.face;
    // Size and centre of the highlighted zone, in face coordinates
    const span = (s) => (s === 0 ? 1 - 2 * EDGE : EDGE);
    const mid = (s) => (s === 0 ? 0 : s * (0.5 - EDGE / 2));
    const w = span(z.su), h = span(z.sv);
    const c = f.n.clone().multiplyScalar(0.502).addScaledVector(f.right, mid(z.su)).addScaledVector(f.up, mid(z.sv));
    this.hl.matrix.makeBasis(f.right.clone().multiplyScalar(w), f.up.clone().multiplyScalar(h), f.n).setPosition(c);
    this.hl.visible = true;
    this.render();
  }

  /** Follow the main camera. */
  sync(mainCamera, target, upAxis) {
    this.root.rotation.set(upAxis === 'y' ? -Math.PI / 2 : 0, 0, 0);
    const dir = mainCamera.position.clone().sub(target).normalize();
    this.camera.position.copy(dir.multiplyScalar(4));
    this.camera.up.copy(mainCamera.up);
    this.camera.lookAt(0, 0, 0);
    this.render();
  }

  render() { this.renderer.render(this.scene, this.camera); }

  setVisible(on) { this.el.hidden = !on; }
}
