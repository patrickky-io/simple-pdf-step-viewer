/* Inspect: recover B-rep faces / edges / vertices from the tessellated STEP model
   and measure them (diameters, lengths, areas, distances, angles), Fusion-360 style.

   occt-import-js gives each body's triangles grouped per B-rep face. From that:
   - an edge is a run of triangle sides that lie on the boundary between two faces,
   - each face / edge is then fitted to a plane, cylinder, sphere, line, circle or arc. */
import * as THREE from 'three';

const V = THREE.Vector3;

/* ----------------------------------------------------------------------
   Topology
   ---------------------------------------------------------------------- */
export function buildTopology(model) {
  const meshes = model.group.children.filter((o) => o.isMesh);
  const diag = model.box.getSize(new V()).length() || 1;
  const q = diag * 1e-6;
  const keyMap = new Map();
  const P = [];
  const faces = [];
  const meshInfo = new Map();

  for (const mesh of meshes) {
    const pos = mesh.geometry.getAttribute('position');
    const idx = mesh.geometry.index.array;
    const pid = new Int32Array(pos.count);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
      const k = Math.round(x / q) + ',' + Math.round(y / q) + ',' + Math.round(z / q);
      let id = keyMap.get(k);
      if (id === undefined) { id = P.length / 3; keyMap.set(k, id); P.push(x, y, z); }
      pid[i] = id;
    }
    const triCount = idx.length / 3;
    const triFace = new Int32Array(triCount).fill(-1);
    let ranges = mesh.userData.faces;
    if (!ranges || !ranges.length) ranges = [[0, triCount - 1]];
    for (const r of ranges) {
      const first = r[0], last = Math.min(r[1], triCount - 1);
      if (last < first) continue;
      const f = { id: faces.length, mesh, first, last, edges: [], info: null };
      faces.push(f);
      for (let t = first; t <= last; t++) triFace[t] = f.id;
    }
    meshInfo.set(mesh, { pid, triFace });
  }

  const NP = P.length / 3;
  const point = (id) => new V(P[id * 3], P[id * 3 + 1], P[id * 3 + 2]);

  // Boundary sides of each face (sides used once inside the face; seams are used twice).
  const segFaces = new Map();
  for (const f of faces) {
    const { pid } = meshInfo.get(f.mesh);
    const idx = f.mesh.geometry.index.array;
    const cnt = new Map();
    const add = (a, b) => {
      if (a === b) return;
      const k = a < b ? a * NP + b : b * NP + a;
      cnt.set(k, (cnt.get(k) || 0) + 1);
    };
    for (let t = f.first; t <= f.last; t++) {
      const a = pid[idx[t * 3]], b = pid[idx[t * 3 + 1]], c = pid[idx[t * 3 + 2]];
      add(a, b); add(b, c); add(c, a);
    }
    for (const [k, c] of cnt) {
      if (c !== 1) continue;
      let s = segFaces.get(k);
      if (!s) segFaces.set(k, (s = []));
      s.push(f.id);
    }
  }

  // Group boundary sides by the faces they separate, then chain them into polylines.
  const groups = new Map();
  for (const [k, fl] of segFaces) {
    const gk = fl.sort((a, b) => a - b).join(',');
    let g = groups.get(gk);
    if (!g) groups.set(gk, (g = []));
    g.push(k);
  }

  const edges = [];
  const verts = [];
  const vertByPid = new Map();
  const vertexAt = (p) => {
    let v = vertByPid.get(p);
    if (!v) { v = { id: verts.length, p: point(p), edges: [] }; verts.push(v); vertByPid.set(p, v); }
    return v;
  };
  const emit = (pids, closed, faceIds) => {
    const e = { id: edges.length, pts: pids.map(point), closed, faces: faceIds, info: null, verts: [] };
    if (!closed) {
      e.verts = [vertexAt(pids[0]), vertexAt(pids[pids.length - 1])];
      for (const v of e.verts) v.edges.push(e);
    }
    edges.push(e);
    for (const fid of faceIds) faces[fid].edges.push(e);
  };

  for (const [gk, segs] of groups) {
    const faceIds = gk.split(',').map(Number);
    const ends = segs.map((k) => [Math.floor(k / NP), k % NP]);
    const adj = new Map();
    ends.forEach(([a, b], i) => {
      if (!adj.has(a)) adj.set(a, []);
      if (!adj.has(b)) adj.set(b, []);
      adj.get(a).push(i); adj.get(b).push(i);
    });
    const used = new Uint8Array(segs.length);
    const walk = (start) => {
      const chain = [start];
      let cur = start;
      for (;;) {
        const list = adj.get(cur);
        let next = -1;
        for (const i of list) if (!used[i]) { next = i; break; }
        if (next < 0) break;
        used[next] = 1;
        cur = ends[next][0] === cur ? ends[next][1] : ends[next][0];
        chain.push(cur);
        if (cur === start) break;
      }
      return chain;
    };
    const chains = [];
    for (const [p, list] of adj) if (list.length !== 2 && list.some((i) => !used[i])) chains.push(walk(p));
    for (let i = 0; i < segs.length; i++) if (!used[i]) chains.push(walk(ends[i][0]));

    for (const ch of chains) {
      if (ch.length < 2) continue;
      for (const [part, closed] of splitAtCorners(ch, point)) emit(part, closed, faceIds);
    }
  }

  return { faces, edges, verts, meshInfo, diag };
}

// Split a chain of point ids at sharp corners (an edge ends where the direction jumps).
function splitAtCorners(ch, point) {
  const closed = ch.length > 3 && ch[0] === ch[ch.length - 1];
  const pts = ch.map(point);
  const n = pts.length;
  const isCorner = (i) => {
    const prev = closed && i === 0 ? pts[n - 2] : pts[i - 1];
    const next = closed && i === n - 1 ? pts[1] : pts[i + 1];
    if (!prev || !next) return false;
    const a = pts[i].clone().sub(prev), b = next.clone().sub(pts[i]);
    const la = a.length(), lb = b.length();
    if (!la || !lb) return false;
    return a.dot(b) / (la * lb) < Math.cos(THREE.MathUtils.degToRad(38));
  };
  const corners = [];
  for (let i = closed ? 0 : 1; i < (closed ? n - 1 : n - 1); i++) if (isCorner(i)) corners.push(i);
  if (!corners.length) return [[ch, closed]];

  const out = [];
  if (closed) {
    const ring = ch.slice(0, -1);
    const m = ring.length;
    for (let c = 0; c < corners.length; c++) {
      const s = corners[c], e = corners[(c + 1) % corners.length];
      const part = [];
      for (let i = s; ; i = (i + 1) % m) { part.push(ring[i]); if (i === e && part.length > 1) break; }
      out.push([part, false]);
    }
  } else {
    let s = 0;
    for (const c of corners) { out.push([ch.slice(s, c + 1), false]); s = c; }
    out.push([ch.slice(s), false]);
  }
  return out;
}

/** The line where two halves of one cylinder meet is not a real edge: ignore it when picking. */
export function isSeam(topo, e) {
  if (e.seam !== undefined) return e.seam;
  e.seam = false;
  if (e.faces.length === 2 && e.faces[0] !== e.faces[1]) {
    const g = faceInfo(topo, topo.faces[e.faces[0]]).group;
    e.seam = !!(g && g.includes(topo.faces[e.faces[1]]));
  }
  return e.seam;
}

/* ----------------------------------------------------------------------
   Classification
   ---------------------------------------------------------------------- */
export function edgeInfo(topo, e) {
  if (e.info) return e.info;
  const base = classifyEdge(topo, e);
  let info = base;
  // A circle split into arcs (common in STEP exports): merge arcs on the same circle.
  if (base.type === 'arc') {
    const tol = Math.max(base.r * 1e-3, 1e-4);
    const group = [e];
    let angle = base.angle, length = base.length;
    for (let i = 0; i < group.length; i++) {
      for (const v of group[i].verts) for (const o of v.edges) {
        if (group.includes(o)) continue;
        const oi = classifyEdge(topo, o);
        if (oi.type !== 'arc' || Math.abs(oi.r - base.r) > tol || oi.center.distanceTo(base.center) > tol) continue;
        if (Math.abs(Math.abs(oi.normal.dot(base.normal)) - 1) > 1e-4) continue;
        group.push(o);
        angle += oi.angle; length += oi.length;
      }
    }
    if (group.length > 1) {
      const full = angle > Math.PI * 2 - 0.02;
      info = { ...base, type: full ? 'circle' : 'arc', angle: Math.min(angle, Math.PI * 2), length, merged: group.length, group };
    }
  }
  e.info = info;
  return info;
}

function classifyEdge(topo, e) {
  if (e.base) return e.base;
  const pts = e.closed ? e.pts.slice(0, -1) : e.pts;
  let length = 0;
  for (let i = 0; i < e.pts.length - 1; i++) length += e.pts[i].distanceTo(e.pts[i + 1]);
  const tol = Math.max(topo.diag * 2e-6, 1e-5);
  let info = { type: 'curve', length };

  if (!e.closed) {
    const a = e.pts[0], b = e.pts[e.pts.length - 1];
    const L = a.distanceTo(b);
    if (L > tol) {
      const dir = b.clone().sub(a).divideScalar(L);
      let dev = 0;
      for (const p of e.pts) dev = Math.max(dev, distPointLine(p, a, dir));
      if (dev < Math.max(tol, L * 1e-4)) info = { type: 'line', length: L, a, b, dir, mid: a.clone().add(b).multiplyScalar(0.5) };
    }
  }
  if (info.type === 'curve' && pts.length >= 3) {
    const c = fitCircle3D(pts);
    if (c && c.err < Math.max(c.r * 2e-3, tol) && c.planeErr < Math.max(c.r * 2e-3, tol)) {
      let ang = 0;
      for (let i = 0; i < e.pts.length - 1; i++) {
        ang += e.pts[i].clone().sub(c.center).angleTo(e.pts[i + 1].clone().sub(c.center));
      }
      const full = e.closed || ang > Math.PI * 2 - 0.02;
      info = { type: full ? 'circle' : 'arc', length, center: c.center, normal: c.normal, r: c.r, angle: full ? Math.PI * 2 : ang };
    }
  }
  e.base = info;
  return info;
}

export function faceInfo(topo, f) {
  if (f.info) return f.info;
  const base = classifyFace(topo, f);
  let info = base;
  // CAD exports often split a hole into two half-cylinders: merge coaxial neighbours.
  if (base.type === 'cylinder' && base.coverage < Math.PI * 2 - 0.05) {
    const group = [f];
    let coverage = base.coverage, tmin = base.tmin, tmax = base.tmax;
    for (let i = 0; i < group.length; i++) {
      for (const e of group[i].edges) for (const fid of e.faces) {
        const g = topo.faces[fid];
        if (group.includes(g)) continue;
        const o = classifyFace(topo, g);
        if (o.type !== 'cylinder' || Math.abs(o.r - base.r) > Math.max(base.r * 1e-3, 1e-4)) continue;
        if (Math.abs(Math.abs(o.axis.dot(base.axis)) - 1) > 1e-5) continue;
        if (distPointLine(o.origin, base.origin, base.axis) > Math.max(base.r * 1e-3, 1e-4)) continue;
        group.push(g);
        coverage += o.coverage;
        const t0 = o.origin.dot(base.axis);
        tmin = Math.min(tmin, t0 - o.length / 2); tmax = Math.max(tmax, t0 + o.length / 2);
      }
    }
    if (group.length > 1) {
      coverage = Math.min(coverage, Math.PI * 2);
      const origin = base.origin.clone().addScaledVector(base.axis, (tmin + tmax) / 2 - base.origin.dot(base.axis));
      info = { ...base, coverage, length: tmax - tmin, origin, mid: origin, center: origin, merged: group.length, group };
    }
  }
  f.info = info;
  return info;
}

function classifyFace(topo, f) {
  if (f.base) return f.base;
  const mesh = f.mesh;
  const pos = mesh.geometry.getAttribute('position');
  const nrm = mesh.geometry.getAttribute('normal');
  const idx = mesh.geometry.index.array;
  const vset = new Set();
  let area = 0;
  const an = new V(), cen = new V();
  const a = new V(), b = new V(), c = new V(), ab = new V(), ac = new V();
  for (let t = f.first; t <= f.last; t++) {
    const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
    vset.add(i0); vset.add(i1); vset.add(i2);
    a.fromBufferAttribute(pos, i0); b.fromBufferAttribute(pos, i1); c.fromBufferAttribute(pos, i2);
    ab.subVectors(b, a); ac.subVectors(c, a);
    const cr = ab.cross(ac);
    const ar = cr.length() / 2;
    area += ar;
    an.add(cr);
    cen.addScaledVector(a.add(b).add(c), ar / 3);
  }
  const vids = [...vset];
  const pts = vids.map((i) => new V().fromBufferAttribute(pos, i));
  if (area > 0) cen.divideScalar(area); else pts.forEach((p) => cen.add(p)), cen.divideScalar(pts.length || 1);
  const tol = Math.max(topo.diag * 5e-6, 1e-5);
  let info = { type: 'surface', area, center: cen };

  // Plane
  if (an.lengthSq() > 0) {
    const n = an.clone().normalize();
    let dev = 0;
    for (const p of pts) dev = Math.max(dev, Math.abs(n.dot(p.clone().sub(cen))));
    if (dev < tol * 4) info = { type: 'plane', area, normal: n, point: cen, center: cen };
  }

  if (info.type === 'surface' && pts.length >= 6) {
    const normals = nrm ? vids.map((i) => new V().fromBufferAttribute(nrm, i).normalize()) : null;
    // Cylinder: all surface normals are perpendicular to the axis.
    if (normals) {
      const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
      for (const n of normals) {
        const v = [n.x, n.y, n.z];
        for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i][j] += v[i] * v[j];
      }
      const { values, vectors } = eigenSym3(M);
      const N = normals.length;
      if (values[0] / N < 3e-4 && values[1] / N > 2e-3) {
        const axis = new V(...vectors[0]).normalize();
        let cyl = fitCylinder(pts, axis);
        // Most CAD holes are axis-aligned: prefer the exact axis when it fits as well.
        const snap = snapAxis(axis);
        if (snap) {
          const c2 = fitCylinder(pts, snap);
          if (c2 && (!cyl || c2.err <= cyl.err * 1.5 + 1e-6)) cyl = c2;
        }
        if (cyl && cyl.err < Math.max(cyl.r * 3e-3, tol * 4)) {
          // Are the normals pointing towards the axis (a hole / inside face)?
          let s = 0;
          pts.forEach((p, i) => {
            const radial = p.clone().sub(cyl.origin);
            radial.addScaledVector(cyl.axis, -radial.dot(cyl.axis));
            s += radial.dot(normals[i]);
          });
          info = { type: 'cylinder', area, ...cyl, inner: s < 0, center: cyl.mid };
        }
      }
    }
    if (info.type === 'surface' && normals) {
      const cone = fitCone(pts, normals, tol);
      if (cone) info = { type: 'cone', area, ...cone, center: cen };
    }
    if (info.type === 'surface') {
      const sph = fitSphere(pts);
      if (sph && sph.err < Math.max(sph.r * 3e-3, tol * 4) && sph.r < topo.diag * 50) {
        info = { type: 'sphere', area, center: sph.center, r: sph.r };
      }
    }
  }
  f.base = info;
  return info;
}

/* ----------------------------------------------------------------------
   Fitting helpers
   ---------------------------------------------------------------------- */
function distPointLine(p, o, dir) {
  const v = p.clone().sub(o);
  return v.addScaledVector(dir, -v.dot(dir)).length();
}

function snapAxis(a) {
  for (const v of [new V(1, 0, 0), new V(0, 1, 0), new V(0, 0, 1)]) {
    const d = a.dot(v);
    if (Math.abs(d) > Math.cos(THREE.MathUtils.degToRad(1)) && Math.abs(d) < 1) return d < 0 ? v.negate() : v;
  }
  return null;
}

function basisFor(n) {
  const t = Math.abs(n.x) < 0.9 ? new V(1, 0, 0) : new V(0, 1, 0);
  const u = new V().crossVectors(n, t).normalize();
  const v = new V().crossVectors(n, u);
  return [u, v];
}

function fitCircle2D(xy) {
  let mx = 0, my = 0;
  for (const [x, y] of xy) { mx += x; my += y; }
  mx /= xy.length; my /= xy.length;
  let sxx = 0, sxy = 0, syy = 0, sx = 0, sy = 0, sz = 0, sxz = 0, syz = 0;
  for (const [x0, y0] of xy) {
    const x = x0 - mx, y = y0 - my, z = x * x + y * y;
    sxx += x * x; sxy += x * y; syy += y * y; sx += x; sy += y; sz += z; sxz += x * z; syz += y * z;
  }
  const n = xy.length;
  const sol = solve([[sxx, sxy, sx], [sxy, syy, sy], [sx, sy, n]], [-sxz, -syz, -sz]);
  if (!sol) return null;
  const [D, E, F] = sol;
  let cx = -D / 2, cy = -E / 2;
  const r2 = cx * cx + cy * cy - F;
  if (!(r2 > 0)) return null;
  let r = Math.sqrt(r2);
  // Refine with a few Gauss-Newton steps on the true (geometric) distance.
  for (let it = 0; it < 8; it++) {
    const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], g = [0, 0, 0];
    for (const [x0, y0] of xy) {
      const x = x0 - mx - cx, y = y0 - my - cy, d = Math.hypot(x, y) || 1e-12;
      const J = [-x / d, -y / d, -1], res = d - r;
      for (let i = 0; i < 3; i++) { g[i] -= J[i] * res; for (let j = 0; j < 3; j++) A[i][j] += J[i] * J[j]; }
    }
    const step = solve(A, g);
    if (!step) break;
    cx += step[0]; cy += step[1]; r += step[2];
    if (Math.abs(step[0]) + Math.abs(step[1]) + Math.abs(step[2]) < r * 1e-10) break;
  }
  let err = 0;
  for (const [x, y] of xy) err = Math.max(err, Math.abs(Math.hypot(x - mx - cx, y - my - cy) - r));
  return { cx: cx + mx, cy: cy + my, r, err };
}

function fitCircle3D(pts) {
  const c = new V();
  pts.forEach((p) => c.add(p));
  c.divideScalar(pts.length);
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const p of pts) {
    const v = [p.x - c.x, p.y - c.y, p.z - c.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i][j] += v[i] * v[j];
  }
  const { vectors } = eigenSym3(M);
  const n = new V(...vectors[0]).normalize();
  let planeErr = 0;
  for (const p of pts) planeErr = Math.max(planeErr, Math.abs(n.dot(p.clone().sub(c))));
  const [u, v] = basisFor(n);
  const xy = pts.map((p) => { const d = p.clone().sub(c); return [d.dot(u), d.dot(v)]; });
  const f = fitCircle2D(xy);
  if (!f) return null;
  const center = c.clone().addScaledVector(u, f.cx).addScaledVector(v, f.cy);
  return { center, normal: n, r: f.r, err: f.err, planeErr };
}

function fitCylinder(pts, axis) {
  const [u, v] = basisFor(axis);
  const xy = pts.map((p) => [p.dot(u), p.dot(v)]);
  const f = fitCircle2D(xy);
  if (!f) return null;
  let tmin = Infinity, tmax = -Infinity;
  for (const p of pts) { const t = p.dot(axis); tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
  const origin = u.clone().multiplyScalar(f.cx).addScaledVector(v, f.cy);
  const mid = origin.clone().addScaledVector(axis, (tmin + tmax) / 2);
  // Angular coverage: the biggest gap between point angles around the axis.
  const angs = xy.map(([x, y]) => Math.atan2(y - f.cy, x - f.cx)).sort((a, b) => a - b);
  let gap = angs[0] + Math.PI * 2 - angs[angs.length - 1];
  for (let i = 1; i < angs.length; i++) gap = Math.max(gap, angs[i] - angs[i - 1]);
  // A gap of one tessellation step (or less) is still a full circle.
  const coverage = gap < 0.7 ? Math.PI * 2 : Math.PI * 2 - gap;
  return { axis, origin: mid.clone(), mid, r: f.r, err: f.err, length: tmax - tmin, coverage, tmin, tmax };
}

function fitSphere(pts) {
  const m = new V();
  pts.forEach((p) => m.add(p));
  m.divideScalar(pts.length);
  const A = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
  const B = [0, 0, 0, 0];
  for (const p of pts) {
    const x = p.x - m.x, y = p.y - m.y, z = p.z - m.z;
    const row = [x, y, z, 1], rhs = -(x * x + y * y + z * z);
    for (let i = 0; i < 4; i++) { B[i] += row[i] * rhs; for (let j = 0; j < 4; j++) A[i][j] += row[i] * row[j]; }
  }
  const s = solve(A, B);
  if (!s) return null;
  const c = new V(-s[0] / 2, -s[1] / 2, -s[2] / 2);
  const r2 = c.lengthSq() - s[3];
  if (!(r2 > 0)) return null;
  const r = Math.sqrt(r2);
  c.add(m);
  let err = 0;
  for (const p of pts) err = Math.max(err, Math.abs(p.distanceTo(c) - r));
  return { center: c, r, err };
}

// Cone: the normals all make the same angle with the axis, and the distance from the
// axis grows linearly along it. The axis direction comes from the normals; the angle
// from the points (OpenCascade's normals are a little noisy).
function fitCone(pts, normals, tol) {
  const mean = new V();
  normals.forEach((n) => mean.add(n));
  mean.divideScalar(normals.length);
  const M = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (const n of normals) {
    const v = [n.x - mean.x, n.y - mean.y, n.z - mean.z];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[i][j] += v[i] * v[j];
  }
  const { values, vectors } = eigenSym3(M);
  const N = normals.length;
  if (values[0] / N > 3e-4 || values[1] / N < 1e-3) return null;
  let axis = new V(...vectors[0]).normalize();
  axis = snapAxis(axis) || axis;
  const [u, v] = basisFor(axis);
  // Axis position: in the plane across the axis, every normal line passes through it.
  const A = [[0, 0], [0, 0]], b = [0, 0];
  pts.forEach((p, i) => {
    let dx = normals[i].dot(u), dy = normals[i].dot(v);
    const L = Math.hypot(dx, dy);
    if (L < 1e-6) return;
    dx /= L; dy /= L;
    const px = p.dot(u), py = p.dot(v);
    const P = [[1 - dx * dx, -dx * dy], [-dx * dy, 1 - dy * dy]];
    for (let r = 0; r < 2; r++) { b[r] += P[r][0] * px + P[r][1] * py; for (let c = 0; c < 2; c++) A[r][c] += P[r][c]; }
  });
  const c = solve(A, b);
  if (!c) return null;
  // radius = r0 + k * t along the axis
  let st = 0, sr = 0, stt = 0, str = 0;
  const rs = pts.map((p) => { const t = p.dot(axis), r = Math.hypot(p.dot(u) - c[0], p.dot(v) - c[1]); st += t; sr += r; stt += t * t; str += t * r; return [t, r]; });
  const n = pts.length, den = n * stt - st * st;
  if (Math.abs(den) < 1e-12) return null;
  const k = (n * str - st * sr) / den, r0 = (sr - k * st) / n;
  let err = 0;
  for (const [t, r] of rs) err = Math.max(err, Math.abs(r0 + k * t - r));
  const half = Math.atan(Math.abs(k));
  let tmin = Infinity, tmax = -Infinity;
  for (const [t] of rs) { tmin = Math.min(tmin, t); tmax = Math.max(tmax, t); }
  const rA = r0 + k * tmin, rB = r0 + k * tmax;
  if (err > Math.max(tol * 20, 0.01, Math.max(rA, rB) * 0.01) || half < 0.01 || half > Math.PI / 2 - 0.01) return null;
  const origin = u.clone().multiplyScalar(c[0]).addScaledVector(v, c[1]);
  return { axis, halfAngle: half, origin: origin.addScaledVector(axis, (tmin + tmax) / 2), rMin: Math.min(rA, rB), rMax: Math.max(rA, rB), length: tmax - tmin };
}

// Jacobi eigen-decomposition of a symmetric 3x3 matrix; values ascending.
function eigenSym3(A0) {
  const a = A0.map((r) => r.slice());
  const v = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  for (let sweep = 0; sweep < 50; sweep++) {
    let off = Math.abs(a[0][1]) + Math.abs(a[0][2]) + Math.abs(a[1][2]);
    if (off < 1e-14) break;
    for (let p = 0; p < 2; p++) {
      for (let q = p + 1; q < 3; q++) {
        if (Math.abs(a[p][q]) < 1e-18) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 3; k++) {
          const akp = a[k][p], akq = a[k][q];
          a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < 3; k++) {
          const apk = a[p][k], aqk = a[q][k];
          a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk;
        }
        for (let k = 0; k < 3; k++) {
          const vkp = v[k][p], vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[i][i] - a[j][j]);
  return {
    values: order.map((i) => a[i][i]),
    vectors: order.map((i) => [v[0][i], v[1][i], v[2][i]]),
  };
}

function solve(A0, b0) {
  const n = b0.length;
  const A = A0.map((r) => r.slice()), b = b0.slice();
  for (let i = 0; i < n; i++) {
    let p = i;
    for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    if (Math.abs(A[p][i]) < 1e-14) return null;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) {
      const f = A[r][i] / A[i][i];
      for (let c = i; c < n; c++) A[r][c] -= f * A[i][c];
      b[r] -= f * b[i];
    }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = b[i];
    for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c];
    x[i] = s / A[i][i];
  }
  return x;
}

/* ----------------------------------------------------------------------
   Describing and measuring selections
   A selection is { kind: 'face'|'edge'|'vertex', ref } (ref = face / edge / vert object).
   ---------------------------------------------------------------------- */
export function describe(topo, sel) {
  if (sel.kind === 'vertex') return { type: 'vertex', p: sel.ref.p };
  if (sel.kind === 'edge') return edgeInfo(topo, sel.ref);
  return faceInfo(topo, sel.ref);
}

// Direction carried by an entity (for angles) and whether it is a plane normal.
function direction(d) {
  if (d.type === 'plane') return d.normal;
  if (d.type === 'line') return d.dir;
  if (d.type === 'cylinder' || d.type === 'cone') return d.axis;
  if (d.type === 'circle' || d.type === 'arc') return d.normal;
  return null;
}

function geometryOf(topo, sel) {
  if (sel.kind === 'vertex') return { points: [sel.ref.p], segs: [], tris: null };
  if (sel.kind === 'edge') {
    const points = [], segs = [];
    for (const e of edgeInfo(topo, sel.ref).group || [sel.ref]) {
      const pts = e.pts;
      points.push(...pts);
      for (let i = 0; i < pts.length - 1; i++) segs.push([pts[i], pts[i + 1]]);
    }
    return { points, segs, tris: null };
  }
  const tris = [], points = [];
  for (const f of faceInfo(topo, sel.ref).group || [sel.ref]) {
    const pos = f.mesh.geometry.getAttribute('position');
    const idx = f.mesh.geometry.index.array;
    const vset = new Set();
    for (let t = f.first; t <= f.last; t++) {
      const tri = [];
      for (let k = 0; k < 3; k++) { const vi = idx[t * 3 + k]; vset.add(vi); tri.push(new V().fromBufferAttribute(pos, vi)); }
      tris.push(new THREE.Triangle(...tri));
    }
    for (const i of vset) points.push(new V().fromBufferAttribute(pos, i));
  }
  return { points, segs: [], tris };
}

function minDistance(A, B) {
  const best = { d: Infinity, a: new V(), b: new V() };
  const tmp = new V();
  const line = new THREE.Line3();
  const pointsVs = (pts, G, swap) => {
    const prims = G.tris ? G.tris.length : G.segs.length || G.points.length;
    const stride = Math.max(1, Math.ceil((pts.length * prims) / 1.5e6));
    for (let i = 0; i < pts.length; i += stride) {
      const p = pts[i];
      if (G.tris) {
        for (const t of G.tris) { t.closestPointToPoint(p, tmp); consider(p, tmp, swap); }
      } else if (G.segs.length) {
        for (const [s0, s1] of G.segs) { line.set(s0, s1); line.closestPointToPoint(p, true, tmp); consider(p, tmp, swap); }
      } else {
        for (const q of G.points) consider(p, q, swap);
      }
    }
  };
  function consider(p, q, swap) {
    const d = p.distanceTo(q);
    if (d < best.d) { best.d = d; if (swap) { best.a.copy(q); best.b.copy(p); } else { best.a.copy(p); best.b.copy(q); } }
  }
  pointsVs(A.points, B, false);
  pointsVs(B.points, A, true);
  if (A.segs.length && B.segs.length && A.segs.length * B.segs.length < 2e6) {
    const c1 = new V(), c2 = new V();
    for (const [a0, a1] of A.segs) for (const [b0, b1] of B.segs) {
      closestSegSeg(a0, a1, b0, b1, c1, c2);
      const d = c1.distanceTo(c2);
      if (d < best.d) { best.d = d; best.a.copy(c1); best.b.copy(c2); }
    }
  }
  return best;
}

function closestSegSeg(p1, q1, p2, q2, c1, c2) {
  const d1 = q1.clone().sub(p1), d2 = q2.clone().sub(p2), r = p1.clone().sub(p2);
  const a = d1.dot(d1), e = d2.dot(d2), f = d2.dot(r);
  let s, t;
  if (a <= 1e-20 && e <= 1e-20) { s = t = 0; }
  else if (a <= 1e-20) { s = 0; t = THREE.MathUtils.clamp(f / e, 0, 1); }
  else {
    const c = d1.dot(r);
    if (e <= 1e-20) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); }
    else {
      const b = d1.dot(d2), den = a * e - b * b;
      s = den !== 0 ? THREE.MathUtils.clamp((b * f - c * e) / den, 0, 1) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = THREE.MathUtils.clamp(-c / a, 0, 1); }
      else if (t > 1) { t = 1; s = THREE.MathUtils.clamp((b - c) / a, 0, 1); }
    }
  }
  c1.copy(p1).addScaledVector(d1, s);
  c2.copy(p2).addScaledVector(d2, t);
}

const projPlane = (p, o, n) => p.clone().addScaledVector(n, -n.dot(p.clone().sub(o)));
const projLine = (p, o, dir) => o.clone().addScaledVector(dir, dir.dot(p.clone().sub(o)));

/* Returns { rows: [[label, value, unit]], line: {a, b, d, label} } for two selections. */
export function measurePair(topo, s1, s2) {
  const A = describe(topo, s1), B = describe(topo, s2);
  const rows = [];
  let headline = null;
  const min = minDistance(geometryOf(topo, s1), geometryOf(topo, s2));

  const dA = direction(A), dB = direction(B);
  let parallel = false, angle = null;
  if (dA && dB) {
    const c = Math.min(1, Math.abs(dA.dot(dB)));
    angle = THREE.MathUtils.radToDeg(Math.acos(c));
    parallel = angle < 0.05;
  }
  const perp = dA && dB && Math.abs(dA.dot(dB)) < 1e-3;
  const hasAxis = (d) => d.type === 'cylinder' || d.type === 'circle' || d.type === 'arc' || d.type === 'cone';
  const axisPoint = (d) => d.type === 'cylinder' ? d.origin : d.center;
  const has = (t, d) => d.type === t;

  const pairs = [[A, B, false], [B, A, true]];
  const add = (label, d, a, b, swap) => {
    rows.push([label, d, 'mm']);
    if (!headline) headline = swap ? { a: b, b: a, d, label } : { a, b, d, label };
  };

  // Specific distances, most meaningful first.
  if (has('plane', A) && has('plane', B) && parallel) {
    const a = min.a, b = projPlane(a, B.point, B.normal);
    add('Distance between faces', a.distanceTo(b), a, b, false);
  }
  if ((A.type === 'circle' || A.type === 'arc') && (B.type === 'circle' || B.type === 'arc')) {
    add('Center distance', A.center.distanceTo(B.center), A.center, B.center, false);
  }
  if ((A.type === 'sphere' || B.type === 'sphere') && (A.center && B.center) && (A.type === 'sphere' || A.type === 'circle' || A.type === 'arc') && (B.type === 'sphere' || B.type === 'circle' || B.type === 'arc')) {
    if (!rows.length) add('Center distance', A.center.distanceTo(B.center), A.center, B.center, false);
  }
  if (hasAxis(A) && hasAxis(B) && parallel && !(A.type !== 'cylinder' && B.type !== 'cylinder' && rows.length)) {
    const a = axisPoint(A), b = projLine(a, axisPoint(B), dB);
    add('Axis distance', a.distanceTo(b), a, b, false);
  }
  for (const [X, Y, swap] of pairs) {
    if (!has('plane', Y)) continue;
    if (X.type === 'vertex') add('Distance to face plane', Math.abs(Y.normal.dot(X.p.clone().sub(Y.point))), X.p, projPlane(X.p, Y.point, Y.normal), swap);
    else if (X.type === 'line' && perp) add('Distance to face plane', Math.abs(Y.normal.dot(X.mid.clone().sub(Y.point))), X.mid, projPlane(X.mid, Y.point, Y.normal), swap);
    else if ((X.type === 'circle' || X.type === 'arc' || X.type === 'sphere')) add('Center to face plane', Math.abs(Y.normal.dot(X.center.clone().sub(Y.point))), X.center, projPlane(X.center, Y.point, Y.normal), swap);
    else if ((X.type === 'cylinder' || X.type === 'cone') && perp) add('Axis to face plane', Math.abs(Y.normal.dot(X.origin ? X.origin.clone().sub(Y.point) : X.center.clone().sub(Y.point))), X.origin || X.center, projPlane(X.origin || X.center, Y.point, Y.normal), swap);
  }
  for (const [X, Y, swap] of pairs) {
    if (X.type !== 'vertex') continue;
    if (Y.type === 'cylinder' || Y.type === 'cone') { const b = projLine(X.p, Y.origin || Y.center, Y.axis); add('Distance to axis', X.p.distanceTo(b), X.p, b, swap); }
    if (Y.type === 'circle' || Y.type === 'arc' || Y.type === 'sphere') add('Distance to center', X.p.distanceTo(Y.center), X.p, Y.center, swap);
    if (Y.type === 'line') { const b = projLine(X.p, Y.a, Y.dir); add('Distance to line', X.p.distanceTo(b), X.p, b, swap); }
  }
  if (A.type === 'line' && B.type === 'line' && parallel) {
    const b = projLine(A.mid, B.a, B.dir);
    add('Distance between lines', A.mid.distanceTo(b), A.mid, b, false);
  }
  for (const [X, Y, swap] of pairs) {
    if (X.type === 'line' && (Y.type === 'cylinder' || Y.type === 'circle' || Y.type === 'arc') && parallel) {
      const b = projLine(X.mid, axisPoint(Y), Y.axis || Y.normal);
      add('Line to axis', X.mid.distanceTo(b), X.mid, b, swap);
    }
  }

  rows.push(['Minimum distance', min.d, 'mm']);
  if (!headline) headline = { a: min.a, b: min.b, d: min.d, label: 'Minimum distance' };
  if (angle !== null) rows.push(['Angle', angle, '°']);
  const delta = headline.b.clone().sub(headline.a);
  return { rows, line: headline, delta };
}
