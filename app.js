import { StepViewer, parseStepFile, buildModel, disposeModel, NAV_SCHEMES } from './step-viewer.js';

/* ======================================================================
   Setup & helpers
   ====================================================================== */
const pdfjsLib = window.pdfjsLib;
pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js';
const PDFJS_DATA = 'vendor/pdfjs/'; // font data for PDFs whose fonts are not embedded (bundled: works offline)
const CSS_UNITS = 96 / 72;
const MAX_LOADED_PDFS = 10;
const MAX_LOADED_MODELS = 6;
const LOOSE_GROUP = 'Opened files';
const THREE_DEG = Math.PI / 180;
const GROUP_COLORS = ['#2f6fed', '#e5484d', '#1f9d55', '#d97706', '#8e4ec6', '#0894b3', '#d6409f', '#6b7280'];

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const html = document.documentElement;
function loadJSON(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } }
function saveJSON(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } }
const fmtMB = (b) => (b / 1048576 >= 1 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

const ICON = {
  close: '<svg viewBox="0 0 24 24"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
  ok: '<svg viewBox="0 0 24 24"><polyline points="5 12 10 17 19 7"/></svg>',
  issue: '<svg viewBox="0 0 24 24"><path d="M12 4l9 16H3z"/><line x1="12" y1="10" x2="12" y2="14"/><line x1="12" y1="17" x2="12" y2="17.01"/></svg>',
  chev: '<svg viewBox="0 0 24 24" class="chev"><polyline points="6 9 12 15 18 9"/></svg>',
  system: '<rect x="3" y="4" width="18" height="12" rx="2"/><line x1="8" y1="20" x2="16" y2="20"/><line x1="12" y1="16" x2="12" y2="20"/>',
  light: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  dark: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
};

const settings = Object.assign({
  theme: 'system', pdfMode: 'scroll', zoom: 'fit-page', dim: false, sidebar: true,
  split: 0.5, upAxis: 'z', edges: true, filter: 'all', preferredView: 'split',
  nav: 'solidworks', reverseWheel: null, sidebarWidth: 280,
}, loadJSON('spv.settings', {}));
const saveSettings = () => saveJSON('spv.settings', settings);
const reviews = loadJSON('spv.reviews', {});
const saveReviews = () => saveJSON('spv.reviews', reviews);

/* ======================================================================
   State: one item ("part") = optional drawing (PDF) + optional model (STEP)
   ====================================================================== */
const items = [];
let activeId = null;
let nextId = 1;
const groupColors = new Map();
const collapsedGroups = new Set();
const colorFor = (g) => {
  if (!groupColors.has(g)) groupColors.set(g, GROUP_COLORS[groupColors.size % GROUP_COLORS.length]);
  return groupColors.get(g);
};
const active = () => items.find((i) => i.id === activeId) || null;
const reviewOf = (it) => reviews[it.key] || {};

function kindOf(name) {
  const ext = name.split('.').pop().toLowerCase();
  if (ext === 'pdf') return 'pdf';
  if (ext === 'step' || ext === 'stp' || ext === 'iges' || ext === 'igs') return 'step';
  return null;
}
const stripExt = (n) => n.replace(/\.[^.]+$/, '');

/**
 * Pairing key: drawing and model match when their names are equal after
 * ignoring case, the extension, separators (space _ - .), the words
 * "drawing"/"dwg"/"drw" and a trailing version like "v3" or "rev 2".
 * e.g. "Bracket_A Drawing v2.pdf"  <->  "bracket-a v5.step"
 */
function partKey(name) {
  let s = stripExt(name).toLowerCase().replace(/[\s_\-.]+/g, ' ');
  s = s.replace(/\b(drawing|dwg|drw)\b/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/\s(v|rev|r)\s?\d+$/, '').trim();
  return s || stripExt(name).toLowerCase();
}
// Tab name: the drawing's file name (usually the tidiest) without "Drawing"/"DWG", else the model's.
function displayName(it) {
  if (it.pdf) {
    const n = stripExt(it.pdf.file.name).replace(/[\s_\-.]*\b(drawing|dwg|drw)\b/gi, '').replace(/^[\s_\-.]+|[\s_\-.]+$/g, '');
    if (n) return n;
  }
  return stripExt((it.step || it.pdf).file.name);
}
const sameFile = (a, b) => a.name === b.name && a.size === b.size && a.lastModified === b.lastModified;
const effectiveView = (it) => (!it.pdf ? '3d' : !it.step ? 'pdf' : it.view || settings.preferredView);

function addFiles(list) {
  list = list.filter((x) => kindOf(x.file.name));
  if (!list.length) { toast('No PDF or STEP files found.'); return; }
  list.sort((a, b) => collator.compare(a.group, b.group) || collator.compare(partKey(a.file.name), partKey(b.file.name)) || collator.compare(a.path, b.path));

  let first = null, created = 0;
  for (const { file, group: g, path, src = null } of list) {
    const kind = kindOf(file.name);
    let group = g;
    // The other half may have been opened from another folder (e.g. the drawings folder first,
    // the models folder later): pair with it when there is exactly one such part.
    const pk = partKey(file.name);
    if (!items.some((i) => i.key === group + '\u0001' + pk)) {
      const others = items.filter((i) => i.group !== group && i.key.split('\u0001')[1] === pk && !i[kind]);
      if (others.length === 1) group = others[0].group;
    }
    const base = group + '\u0001' + pk;
    let key = base, it = null, n = 1, duplicate = false;
    // Same part name already has this kind of file? Either it's the same file (skip) or a variant (new part).
    for (;;) {
      it = items.find((i) => i.key === key) || null;
      if (!it || !it[kind]) break;
      if (sameFile(it[kind].file, file)) { duplicate = true; break; }
      key = base + '#' + (++n);
    }
    if (duplicate) { first ??= it; continue; }
    if (!it) {
      it = { id: nextId++, key, group, name: '', pdf: null, step: null, view: null };
      colorFor(group);
      let at = -1;
      for (let i = items.length - 1; i >= 0; i--) if (items[i].group === group) { at = i; break; }
      if (at >= 0) items.splice(at + 1, 0, it); else items.push(it);
      created++;
    }
    it[kind] = kind === 'pdf'
      ? { file, path, src, proxy: null, loading: null, error: null, numPages: 0, sizes: null, page: 1, frac: null, rotation: 0 }
      : { file, path, src, model: null, loading: null, error: null, keepView: null };
    it.name = displayName(it);
    first ??= it;
  }
  renderTabs();
  renderSidebar();
  if (first) activate(first.id);
  if (created) {
    const paired = items.filter((i) => i.pdf && i.step).length;
    toast(`${created} part${created === 1 ? '' : 's'} opened · ${paired} with drawing + model`);
  }
}

function closeItems(ids) {
  const set = new Set(ids);
  if (!set.size) return;
  const curIdx = items.findIndex((i) => i.id === activeId);
  for (const it of items.filter((i) => set.has(i.id))) {
    if (it.pdf?.proxy) it.pdf.proxy.destroy();
    if (it.step?.model) {
      if (stepView.model === it.step.model) stepView.setModel(null);
      disposeModel(it.step.model);
    }
    if (pv.item === it) { teardownPages(); pv.item = null; pv.built = false; }
  }
  for (let i = items.length - 1; i >= 0; i--) if (set.has(items[i].id)) items.splice(i, 1);
  if (set.has(activeId)) {
    const next = items[Math.min(curIdx, items.length - 1)] || null;
    activeId = null;
    renderTabs(); renderSidebar();
    activate(next ? next.id : null);
  } else { renderTabs(); renderSidebar(); }
}

/* ======================================================================
   Activation & layout of the workspace
   ====================================================================== */
const panes = $('panes'), pdfPane = $('pdfPane');

function activate(id) {
  const prev = active();
  if (prev && prev.id !== id) savePdfPosition(prev);
  activeId = id;
  renderTabs();
  renderSidebar();
  showActive();
  const tab = $('tabs').querySelector(`.tab[data-id="${id}"]`);
  if (tab) tab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function showActive() {
  const it = active();
  document.body.classList.toggle('no-doc', !it);
  $('emptyState').hidden = !!it;
  panes.hidden = !it;
  if (!it) {
    teardownPages(); pv.item = null; pv.built = false;
    stepView.setModel(null);
    updateToolbar();
    return;
  }
  const view = effectiveView(it);
  panes.className = 'panes view-' + view;
  document.body.classList.toggle('no-pdf', view === '3d');
  applySplit();
  $('pdfLabel').textContent = it.pdf ? 'Drawing · ' + it.pdf.file.name : '';
  $('stepLabel').textContent = it.step ? 'Model · ' + it.step.file.name : '';
  if (view !== '3d') showPdf(it);
  if (view !== 'pdf') showStep(it);
  updateToolbar();
}

function setView(v) {
  const it = active();
  if (!it || !it.pdf || !it.step) return;
  savePdfPosition(it);
  it.view = v;
  settings.preferredView = v;
  saveSettings();
  showActive();
}

function applySplit() {
  const split = panes.classList.contains('view-split');
  pdfPane.style.flex = split ? `0 0 ${settings.split * 100}%` : '';
  $('stepPane').style.flex = split ? '1 1 0' : '';
}

/* ======================================================================
   PDF drawing view
   ====================================================================== */
const viewer = $('viewer'), pagesEl = $('pages');
const pv = { item: null, token: 0, pages: [], built: false, needsBuild: false, lastW: 0, lastH: 0, observer: null };
const pdfLRU = [];

function touchPdf(it) {
  const i = pdfLRU.indexOf(it);
  if (i >= 0) pdfLRU.splice(i, 1);
  pdfLRU.push(it);
  while (pdfLRU.length > MAX_LOADED_PDFS) {
    const old = pdfLRU.find((x) => x !== pv.item && x !== active());
    if (!old) break;
    pdfLRU.splice(pdfLRU.indexOf(old), 1);
    if (old.pdf?.proxy) { old.pdf.proxy.destroy(); old.pdf.proxy = null; }
  }
}

function ensurePdf(it) {
  const p = it.pdf;
  if (p.proxy) { touchPdf(it); return Promise.resolve(p.proxy); }
  if (!p.loading) {
    p.loading = (async () => {
      try {
        const data = new Uint8Array(await p.file.arrayBuffer());
        const task = pdfjsLib.getDocument({
          data, isEvalSupported: false,
          cMapUrl: PDFJS_DATA + 'cmaps/', cMapPacked: true,
          standardFontDataUrl: PDFJS_DATA + 'standard_fonts/',
        });
        task.onPassword = (update, reason) => {
          const pw = prompt(`"${p.file.name}" is password protected.${reason === 2 ? ' That password was wrong.' : ''}\nPassword:`);
          if (pw === null) task.destroy(); else update(pw);
        };
        const proxy = await task.promise;
        if (!items.includes(it) || it.pdf !== p) { proxy.destroy(); return null; }
        const n = proxy.numPages;
        if (!p.sizes) {
          const sizes = new Array(n);
          const lim = Math.min(n, 400);
          await Promise.all(Array.from({ length: lim }, (_, i) => proxy.getPage(i + 1).then((pg) => {
            const v = pg.getViewport({ scale: 1 });
            sizes[i] = { w: v.width, h: v.height };
          })));
          for (let i = 0; i < n; i++) if (!sizes[i]) sizes[i] = sizes[0];
          p.sizes = sizes;
        }
        p.proxy = proxy;
        p.numPages = n;
        p.page = clamp(p.page, 1, n);
        p.error = null;
        touchPdf(it);
      } catch (e) {
        p.error = e && e.name === 'PasswordException' ? 'This PDF needs a password.' : (e && e.message) || String(e);
      } finally {
        p.loading = null;
        renderTabs();
      }
      return p.proxy;
    })();
    renderTabs();
  }
  return p.loading;
}

function setStatus(elId, htmlStr) {
  const s = $(elId);
  s.hidden = !htmlStr;
  s.innerHTML = htmlStr ? `<div>${htmlStr}</div>` : '';
}
const loadingHtml = (what, file) => `<div class="spin"></div>Loading ${what}…<br><span class="muted">${esc(file.name)} · ${fmtMB(file.size)}</span>`;
const errorHtml = (what, msg) => `<div class="err">Couldn't open this ${what}</div>${esc(msg)}`;

async function showPdf(it, force = false) {
  if (!force && pv.item === it && (pv.built || pv.needsBuild)) { layoutIfResized(); updatePageUI(); return; }
  const token = ++pv.token;
  teardownPages();
  pv.item = it;
  pv.built = false;
  const p = it.pdf;
  if (!p.proxy) {
    setStatus('pdfStatus', p.error ? errorHtml('drawing', p.error) : loadingHtml('drawing', p.file));
    updatePageUI();
    if (!p.error) await ensurePdf(it);
    if (token !== pv.token) return;
    if (!p.proxy) { setStatus('pdfStatus', errorHtml('drawing', p.error || 'Unknown error')); updateToolbar(); return; }
  }
  setStatus('pdfStatus', null);
  buildPages();
  updateToolbar();
}

function teardownPages() {
  if (pv.observer) { pv.observer.disconnect(); pv.observer = null; }
  for (const pg of pv.pages) if (pg.task) pg.task.cancel();
  pv.pages = [];
  pagesEl.replaceChildren();
}

function scaleFor(w, h, aw, ah) {
  const z = settings.zoom;
  if (z === 'fit-width') return Math.max(aw, 80) / w;
  if (z === 'fit-page') return Math.max(Math.min(aw / w, ah / h), 0.05);
  return parseFloat(z) * CSS_UNITS;
}

function buildPages() {
  const it = pv.item;
  if (!it || !it.pdf || !it.pdf.proxy) return;
  if (!viewer.clientWidth || !viewer.clientHeight) { pv.needsBuild = true; return; }
  pv.needsBuild = false;
  const p = it.pdf;
  const single = settings.pdfMode === 'single';
  viewer.classList.toggle('single', single);
  teardownPages();
  pv.token++;

  const availW = viewer.clientWidth - (single ? 120 : 32);
  const availH = viewer.clientHeight - 32;
  const nums = single ? [p.page] : Array.from({ length: p.numPages }, (_, i) => i + 1);
  const frag = document.createDocumentFragment();
  for (const n of nums) {
    let { w, h } = p.sizes[n - 1];
    if (p.rotation % 180) [w, h] = [h, w];
    const scale = scaleFor(w, h, availW, availH);
    const div = document.createElement('div');
    div.className = 'page placeholder';
    div.style.width = Math.floor(w * scale) + 'px';
    div.style.height = Math.floor(h * scale) + 'px';
    if (!single) div.innerHTML = `<span class="page-num">${n}</span>`;
    frag.appendChild(div);
    pv.pages.push({ n, el: div, scale, rendered: false, task: null });
  }
  pagesEl.appendChild(frag);

  const byEl = new Map(pv.pages.map((pg) => [pg.el, pg]));
  pv.observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      const pg = byEl.get(e.target);
      if (e.isIntersecting) renderPage(pg); else unrenderPage(pg);
    }
  }, { root: viewer, rootMargin: '150% 25%' });
  for (const pg of pv.pages) pv.observer.observe(pg.el);

  pv.built = true;
  pv.lastW = viewer.clientWidth;
  pv.lastH = viewer.clientHeight;

  // Restore position
  if (single) {
    viewer.scrollTop = 0;
  } else {
    const el = pv.pages[p.page - 1].el;
    viewer.scrollTop = p.frac == null ? el.offsetTop - 16 : el.offsetTop + p.frac * el.offsetHeight;
  }
  viewer.scrollLeft = Math.max(0, (viewer.scrollWidth - viewer.clientWidth) / 2);
  updatePageUI();
}

async function renderPage(pg) {
  if (pg.rendered) return;
  pg.rendered = true;
  const it = pv.item, token = pv.token, p = it.pdf;
  try {
    const page = await p.proxy.getPage(pg.n);
    if (token !== pv.token || !pg.rendered) return;
    const viewport = page.getViewport({ scale: pg.scale, rotation: (page.rotate + p.rotation) % 360 });
    let dpr = window.devicePixelRatio || 1;
    const maxPx = 32e6; // keep huge zoomed drawings from exhausting memory
    if (viewport.width * viewport.height * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (viewport.width * viewport.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    pg.task = page.render({
      canvasContext: canvas.getContext('2d', { alpha: false }),
      viewport,
      transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null,
    });
    await pg.task.promise;
    pg.task = null;
    if (token !== pv.token || !pg.rendered) return;
    pg.el.querySelector('canvas')?.remove();
    pg.el.querySelector('.textLayer')?.remove();
    pg.el.prepend(canvas);
    pg.el.classList.remove('placeholder');
    const tl = document.createElement('div');
    tl.className = 'textLayer';
    pg.el.style.setProperty('--scale-factor', viewport.scale);
    pg.el.appendChild(tl);
    pdfjsLib.renderTextLayer({ textContentSource: page.streamTextContent(), container: tl, viewport }).promise.catch(() => {});
  } catch (e) {
    pg.task = null;
    if (!e || e.name !== 'RenderingCancelledException') { console.warn(e); pg.rendered = false; }
  }
}

function unrenderPage(pg) {
  if (!pg.rendered) return;
  pg.rendered = false;
  if (pg.task) { pg.task.cancel(); pg.task = null; }
  pg.el.querySelector('canvas')?.remove();
  pg.el.querySelector('.textLayer')?.remove();
  pg.el.classList.add('placeholder');
}

function savePdfPosition(it) {
  if (!it || !it.pdf || pv.item !== it || !pv.built || settings.pdfMode === 'single') return;
  const pg = pv.pages[it.pdf.page - 1];
  if (pg) it.pdf.frac = (viewer.scrollTop - pg.el.offsetTop) / pg.el.offsetHeight;
}

function relayout() {
  if (!pv.item) return;
  savePdfPosition(pv.item);
  buildPages();
}

function layoutIfResized() {
  if (!pv.item || !viewer.clientWidth) return;
  if (pv.needsBuild) { buildPages(); return; }
  if (!pv.built) return;
  const fit = settings.zoom === 'fit-width' || settings.zoom === 'fit-page';
  const changed = viewer.clientWidth !== pv.lastW || (settings.zoom === 'fit-page' && viewer.clientHeight !== pv.lastH);
  if (fit && changed) relayout();
}

let resizeTimer = 0;
new ResizeObserver(() => { clearTimeout(resizeTimer); resizeTimer = setTimeout(layoutIfResized, 90); }).observe(viewer);

let scrollRaf = 0;
viewer.addEventListener('scroll', () => {
  if (scrollRaf) return;
  scrollRaf = requestAnimationFrame(() => {
    scrollRaf = 0;
    if (!pv.built || settings.pdfMode === 'single' || !pv.pages.length) return;
    const y = viewer.scrollTop + viewer.clientHeight * 0.35;
    let lo = 0, hi = pv.pages.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (pv.pages[mid].el.offsetTop <= y) lo = mid; else hi = mid - 1; }
    const p = pv.item.pdf;
    if (p.page !== pv.pages[lo].n) { p.page = pv.pages[lo].n; updatePageUI(); }
  });
}, { passive: true });

function goToPage(n) {
  const it = pv.item;
  if (!it || !it.pdf || !it.pdf.proxy || !pv.built) return;
  const p = it.pdf;
  n = clamp(n, 1, p.numPages);
  if (settings.pdfMode === 'single') {
    if (n === p.page) return;
    p.page = n; p.frac = null;
    buildPages();
  } else {
    p.page = n;
    viewer.scrollTop = pv.pages[n - 1].el.offsetTop - 8;
  }
  updatePageUI();
}
const pageStep = (d) => pv.item?.pdf && goToPage(pv.item.pdf.page + d);

function setZoom(z) {
  settings.zoom = String(z);
  saveSettings();
  relayout();
  updateToolbar();
}
function currentZoom() {
  const pg = pv.pages.find((x) => x.n === pv.item?.pdf?.page) || pv.pages[0];
  return pg ? pg.scale / CSS_UNITS : 1;
}
function zoomBy(f) {
  const z = clamp(currentZoom() * f, 0.1, 8);
  setZoom(Math.round(z * 100) / 100);
}

function setPdfMode(m) {
  if (settings.pdfMode === m) return;
  savePdfPosition(pv.item);
  settings.pdfMode = m;
  saveSettings();
  relayout();
  updateToolbar();
}

// Ctrl+wheel zoom; in page mode, wheel at the end of a page flips to the next one.
let wheelLock = 0;
viewer.addEventListener('wheel', (e) => {
  if (e.ctrlKey) {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    return;
  }
  if (settings.pdfMode !== 'single' || !pv.built || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
  const atTop = viewer.scrollTop <= 0;
  const atBottom = viewer.scrollTop + viewer.clientHeight >= viewer.scrollHeight - 1;
  if ((e.deltaY > 0 && atBottom) || (e.deltaY < 0 && atTop)) {
    e.preventDefault();
    const now = Date.now();
    if (now - wheelLock < 350) return;
    wheelLock = now;
    pageStep(e.deltaY > 0 ? 1 : -1);
  }
}, { passive: false });

/* ======================================================================
   3D model view
   ====================================================================== */
const stepView = new StepViewer({
  host: $('stepHost'),
  overlay: $('measureLayer'),
  info: $('stepInfo'),
  panel: $('inspectPanel'),
  onInspectClose: () => setInspecting(false),
});
if (!NAV_SCHEMES[settings.nav]) settings.nav = 'solidworks';
const wheelReversed = () => settings.reverseWheel ?? NAV_SCHEMES[settings.nav].reverseWheel;
stepView.setNavigation(settings.nav, wheelReversed());
stepView.upAxis = settings.upAxis;
stepView.showEdges = settings.edges;
const modelLRU = [];

function touchModel(it) {
  const i = modelLRU.indexOf(it);
  if (i >= 0) modelLRU.splice(i, 1);
  modelLRU.push(it);
  while (modelLRU.length > MAX_LOADED_MODELS) {
    const old = modelLRU.find((x) => x !== active());
    if (!old) break;
    modelLRU.splice(modelLRU.indexOf(old), 1);
    if (old.step?.model) {
      if (stepView.model === old.step.model) stepView.setModel(null);
      disposeModel(old.step.model);
      old.step.model = null;
    }
  }
}

function ensureModel(it) {
  const s = it.step;
  if (s.model) { touchModel(it); return Promise.resolve(s.model); }
  if (!s.loading) {
    s.loading = (async () => {
      try {
        const meshes = await parseStepFile(s.file);
        if (!items.includes(it) || it.step !== s) return null;
        if (!meshes.length) throw new Error('The file contains no solid geometry.');
        s.model = buildModel(meshes);
        if (s.keepView) {
          // Same camera after a reload; if the part's size or position changed a lot, refit in the same direction.
          const a = s.keepView.box, b = s.model.box, V = a.min.constructor;
          const d = Math.max(a.getSize(new V()).length(), b.getSize(new V()).length(), 1e-6);
          const moved = a.min.distanceTo(b.min) + a.max.distanceTo(b.max);
          s.model.view = { ...s.keepView, refit: moved > 0.15 * d };
          s.keepView = null;
        }
        s.error = null;
        touchModel(it);
      } catch (e) {
        s.error = (e && e.message) || String(e);
      } finally {
        s.loading = null;
        renderTabs();
        renderSidebar();
      }
      return s.model;
    })();
    renderTabs();
  }
  return s.loading;
}

async function showStep(it) {
  const s = it.step;
  if (s.model) {
    setStatus('stepStatus', null);
    stepView.setModel(s.model);
    touchModel(it);
    prefetchNext(it);
    return;
  }
  stepView.setModel(null);
  if (s.error) { setStatus('stepStatus', errorHtml('model', s.error)); return; }
  setStatus('stepStatus', loadingHtml('3D model', s.file) + (s.file.size > 20e6 ? '<br><span class="muted">Large models can take a while.</span>' : ''));
  await ensureModel(it);
  if (activeId !== it.id || effectiveView(it) === 'pdf') return;
  if (s.model) { setStatus('stepStatus', null); stepView.setModel(s.model); prefetchNext(it); }
  else setStatus('stepStatus', errorHtml('model', s.error || 'Unknown error'));
}

// Read the next part's model in the background so it's ready when you get there.
function prefetchNext(it) {
  const i = items.indexOf(it);
  const next = items.slice(i + 1).find((x) => x.step && !x.step.model && !x.step.loading && !x.step.error);
  if (next && next.step.file.size < 60e6) ensureModel(next);
}

function setInspecting(on) {
  stepView.setInspecting(on);
  updateToolbar();
}

/* ======================================================================
   Review (OK / issue / note per part)
   ====================================================================== */
function setReview(it, s) {
  if (!it) return;
  const r = reviews[it.key] || {};
  r.s = r.s === s ? null : s;
  r.t = Date.now();
  if (!r.s && !r.note) delete reviews[it.key]; else reviews[it.key] = r;
  saveReviews();
  renderTabs(); renderSidebar(); updateToolbar();
  if (r.s === 'issue') $('noteInput').focus();
}

function nextUnchecked() {
  if (!items.length) return;
  const start = Math.max(0, items.findIndex((i) => i.id === activeId));
  for (let k = 1; k <= items.length; k++) {
    const it = items[(start + k) % items.length];
    if (!reviewOf(it).s) { activate(it.id); return; }
  }
  toast('All open parts are checked.');
}

let noteTimer = 0;
$('noteInput').addEventListener('input', (e) => {
  const it = active();
  if (!it) return;
  const r = reviews[it.key] || {};
  r.note = e.target.value;
  if (!r.s && !r.note) delete reviews[it.key]; else reviews[it.key] = r;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => { saveReviews(); renderSidebar(); }, 300);
});
$('noteInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') e.target.blur(); });

function exportReview() {
  if (!items.length) { toast('Open some parts first.'); return; }
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Folder', 'Part', 'Drawing', 'Model', 'Status', 'Note']];
  for (const it of items) {
    const r = reviewOf(it);
    rows.push([it.group, it.name, it.pdf?.file.name || '(missing)', it.step?.file.name || '(missing)',
      r.s === 'ok' ? 'OK' : r.s === 'issue' ? 'Issue' : 'Not checked', r.note || '']);
  }
  const csv = '﻿' + rows.map((r) => r.map(q).join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  const groups = [...new Set(items.map((i) => i.group))];
  a.download = `review - ${groups.length === 1 ? groups[0] : 'parts'} - ${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ======================================================================
   Rendering: tabs, sidebar, toolbar
   ====================================================================== */
function markHtml(it) {
  if (it.pdf?.loading || it.step?.loading) return '<span class="spin" title="Loading"></span>';
  const s = reviewOf(it).s;
  if (s === 'ok') return `<span class="mark ok" title="Checked: OK">${ICON.ok}</span>`;
  if (s === 'issue') return `<span class="mark issue" title="Has an issue">${ICON.issue}</span>`;
  return '<span class="mark none" title="Not checked yet"></span>';
}
function kindsHtml(it) {
  const pdfT = it.pdf ? (it.pdf.error ? 'Drawing failed to open' : it.pdf.file.name) : 'No matching drawing';
  const stepT = it.step ? (it.step.error ? 'Model failed to open' : it.step.file.name) : 'No matching model';
  return `<span class="kinds"><span class="kind pdf${it.pdf ? '' : ' missing'}" title="${esc(pdfT)}">PDF</span>` +
    `<span class="kind step${it.step ? '' : ' missing'}" title="${esc(stepT)}">3D</span></span>`;
}
const tooltip = (it) => [it.name, `Folder: ${it.group}`, `Drawing: ${it.pdf ? it.pdf.path || it.pdf.file.name : '—'}`, `Model: ${it.step ? it.step.path || it.step.file.name : '—'}`].join('\n');

const tabsEl = $('tabs');
function renderTabs() {
  tabsEl.innerHTML = items.map((it) =>
    `<div class="tab${it.id === activeId ? ' active' : ''}" role="tab" draggable="true" data-id="${it.id}" style="--group-color:${colorFor(it.group)}" title="${esc(tooltip(it))}">` +
    markHtml(it) + `<span class="tab-title">${esc(it.name)}</span>` + kindsHtml(it) +
    `<button class="tab-close" title="Close (Alt+W)">${ICON.close}</button></div>`).join('');
  $('tabCount').textContent = items.length > 1 ? items.length : '';
}

function matchesFilter(it, text) {
  const r = reviewOf(it);
  const f = settings.filter;
  if (f === 'todo' && r.s) return false;
  if (f === 'issue' && r.s !== 'issue') return false;
  if (f === 'ok' && r.s !== 'ok') return false;
  if (!text) return true;
  return (it.name + ' ' + it.group + ' ' + (r.note || '')).toLowerCase().includes(text);
}

function renderSidebar() {
  let ok = 0, issue = 0;
  for (const it of items) { const s = reviewOf(it).s; if (s === 'ok') ok++; else if (s === 'issue') issue++; }
  $('cntAll').textContent = items.length;
  $('cntTodo').textContent = items.length - ok - issue;
  $('cntIssue').textContent = issue;
  $('cntOk').textContent = ok;
  $('progressBar').style.width = items.length ? ((ok + issue) / items.length * 100) + '%' : '0';
  for (const b of $('statusChips').children) b.setAttribute('aria-checked', String(b.dataset.f === settings.filter));

  const text = $('filterInput').value.trim().toLowerCase();
  const groups = new Map();
  for (const it of items) {
    if (!groups.has(it.group)) groups.set(it.group, []);
    groups.get(it.group).push(it);
  }
  let out = '';
  for (const [g, list] of groups) {
    const shown = list.filter((it) => matchesFilter(it, text));
    if (!shown.length) continue;
    const done = list.filter((it) => reviewOf(it).s).length;
    out += `<div class="doc-group${collapsedGroups.has(g) && !text ? ' collapsed' : ''}" data-group="${esc(g)}" style="--group-color:${colorFor(g)}">` +
      `<div class="group-head">${ICON.chev}<span class="dot"></span><span class="name" title="${esc(g)}">${esc(g)}</span>` +
      `<span class="count">${done}/${list.length}</span><button class="group-close" title="Close all parts from this folder">${ICON.close}</button></div><div class="group-items">`;
    for (const it of shown) {
      const note = reviewOf(it).note;
      out += `<div class="doc-item${it.id === activeId ? ' active' : ''}" data-id="${it.id}" title="${esc(tooltip(it))}">` +
        markHtml(it) + `<div class="body"><div class="name">${esc(it.name)}</div>${note ? `<div class="note">${esc(note)}</div>` : ''}</div>` +
        kindsHtml(it) + `<button class="x" title="Close">${ICON.close}</button></div>`;
    }
    out += '</div></div>';
  }
  $('docList').innerHTML = out || `<div class="none">${items.length ? 'No parts match.' : 'No parts open.'}</div>`;
  renderRail();
}

function updatePageUI() {
  const it = active();
  const p = it && pv.item === it ? it.pdf : null;
  const ready = !!(p && p.proxy && pv.built);
  const input = $('pageInput');
  if (document.activeElement !== input) input.value = ready ? p.page : '';
  $('pageCount').textContent = '/ ' + (ready ? p.numPages : '–');
  $('btnPrev').disabled = !ready || p.page <= 1;
  $('btnNext').disabled = !ready || p.page >= p.numPages;
  const single = ready && settings.pdfMode === 'single' && p.numPages > 1;
  $('flipPrev').hidden = $('flipNext').hidden = !single;
  if (single) { $('flipPrev').disabled = p.page <= 1; $('flipNext').disabled = p.page >= p.numPages; }
}

function updateToolbar() {
  const it = active();
  const view = it ? effectiveView(it) : null;
  const set = (id, on) => $(id).setAttribute('aria-checked', String(on));
  set('viewPdf', view === 'pdf'); set('viewSplit', view === 'split'); set('view3d', view === '3d');
  $('viewPdf').disabled = !it?.pdf;
  $('view3d').disabled = !it?.step;
  $('viewSplit').disabled = !(it?.pdf && it?.step);
  set('modeScroll', settings.pdfMode === 'scroll'); set('modeSingle', settings.pdfMode === 'single');

  const zs = $('zoomSelect');
  const opt = [...zs.options].find((o) => o.value === settings.zoom && !o.hidden);
  if (opt) zs.value = settings.zoom;
  else { const c = zs.querySelector('option[value="custom"]'); c.textContent = Math.round(parseFloat(settings.zoom) * 100) + '%'; zs.value = 'custom'; }

  const r = it ? reviewOf(it) : {};
  $('btnOk').classList.toggle('on', r.s === 'ok');
  $('btnIssue').classList.toggle('on', r.s === 'issue');
  if (document.activeElement !== $('noteInput')) $('noteInput').value = r.note || '';

  $('btnDim').classList.toggle('on', settings.dim);
  $('btnEdges').classList.toggle('on', stepView.showEdges);
  $('btnInspect').classList.toggle('on', stepView.inspecting);
  $('navSelect').value = settings.nav;
  $('navSelect').title = 'Mouse navigation: ' + NAV_SCHEMES[settings.nav].hint;
  $('btnWheel').classList.toggle('on', wheelReversed());
  $('btnUp').textContent = stepView.upAxis.toUpperCase() + ' up';
  updatePageUI();
}

/* ======================================================================
   Theme
   ====================================================================== */
const mq = matchMedia('(prefers-color-scheme: dark)');
function applyTheme() {
  const dark = settings.theme === 'dark' || (settings.theme === 'system' && mq.matches);
  html.dataset.theme = dark ? 'dark' : 'light';
  // The app window's title bar takes this colour: match the tab bar.
  document.querySelector('meta[name=theme-color]').content = getComputedStyle(html).getPropertyValue('--surface-2').trim() || (dark ? '#262a30' : '#eceef1');
  $('themeIcon').innerHTML = ICON[settings.theme];
  $('themeLabel').textContent = settings.theme[0].toUpperCase() + settings.theme.slice(1);
  stepView.setTheme(getComputedStyle(html).getPropertyValue('--model-bg').trim() || '#eef0f3', dark);
  document.body.classList.toggle('dim-pages', settings.dim);
}
mq.addEventListener('change', () => { if (settings.theme === 'system') applyTheme(); });

/* ======================================================================
   Opening files & folders
   ====================================================================== */
async function openFolder() {
  if (!window.showDirectoryPicker) { $('folderInput').click(); return; }
  let dir;
  try { dir = await window.showDirectoryPicker({ id: 'spv-folder', mode: 'read' }); }
  catch (e) { if (e.name !== 'AbortError') $('folderInput').click(); return; }
  toast(`Reading "${dir.name}"…`);
  const out = [];
  await walkHandle(dir, '', dir.name, out, 0);
  addFiles(out);
}
async function walkHandle(dir, prefix, group, out, depth) {
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'file') { if (kindOf(name)) out.push({ file: await h.getFile(), group, path: prefix + name, src: h }); }
    else if (depth < 8 && !name.startsWith('.')) await walkHandle(h, prefix + name + '/', group, out, depth + 1);
  }
}

async function openFiles() {
  if (!window.showOpenFilePicker) { $('fileInput').click(); return; }
  let handles;
  try {
    handles = await window.showOpenFilePicker({
      id: 'spv-files', multiple: true,
      types: [{ description: 'Drawings and 3D models', accept: { 'application/pdf': ['.pdf'], 'application/octet-stream': ['.step', '.stp', '.iges', '.igs'] } }],
    });
  } catch (e) { if (e.name !== 'AbortError') $('fileInput').click(); return; }
  const out = [];
  for (const h of handles) out.push({ file: await h.getFile(), group: LOOSE_GROUP, path: h.name, src: h });
  addFiles(out);
}

/* ----------------------------------------------------------------------
   Reload: read changed drawings and models again (F5)
   ---------------------------------------------------------------------- */
async function freshFile(rec) {
  if (!rec.src) return undefined; // opened in a way that can't be read again
  if (rec.src.getFile) return rec.src.getFile();
  return entryFile(rec.src);
}

let reloading = false;
async function reloadFiles(quiet = false) {
  if (reloading || !items.length) return;
  reloading = true;
  const changed = [], missing = [];
  let stale = 0;
  try {
    for (const it of [...items]) {
      for (const kind of ['pdf', 'step']) {
        const rec = it[kind];
        if (!rec) continue;
        let f;
        try { f = await freshFile(rec); } catch { missing.push(rec.file.name); continue; }
        if (f === undefined) { stale++; continue; }
        if (sameFile(f, rec.file) && !rec.error) continue;
        if (sameFile(f, rec.file) && quiet) continue; // don't retry broken files on every focus
        rec.file = f;
        rec.error = null;
        if (kind === 'pdf') {
          if (pv.item === it) savePdfPosition(it);
          if (rec.proxy) { rec.proxy.destroy(); rec.proxy = null; }
          rec.sizes = null; rec.numPages = 0;
          if (pv.item === it) { pv.item = null; pv.built = false; pv.needsBuild = false; }
        } else {
          if (rec.model) {
            if (stepView.model === rec.model) stepView.setModel(null); // keeps the camera in model.view
            rec.keepView = rec.model.view ? { ...rec.model.view, box: rec.model.box.clone() } : null;
            disposeModel(rec.model);
            rec.model = null;
            const i = modelLRU.indexOf(it);
            if (i >= 0) modelLRU.splice(i, 1);
          }
        }
        changed.push(f.name);
      }
    }
  } finally { reloading = false; }
  if (changed.length) { renderTabs(); renderSidebar(); showActive(); }
  if (changed.length) toast(changed.length === 1 ? `Reloaded ${changed[0]}` : `Reloaded ${changed.length} changed files`);
  else if (missing.length) toast(`Not found any more: ${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}`);
  else if (!quiet) toast(stale ? 'No changes found. Some files were opened in a way that can\'t be re-read; open them again with Folder or drag & drop.' : 'No changes found.');
}
// Coming back to the window (e.g. after saving in the CAD program) picks up changes automatically.
addEventListener('focus', () => { if (document.visibilityState === 'visible') reloadFiles(true); });

$('fileInput').addEventListener('change', (e) => {
  addFiles([...e.target.files].map((file) => ({ file, group: LOOSE_GROUP, path: file.name })));
  e.target.value = '';
});
$('folderInput').addEventListener('change', (e) => {
  addFiles([...e.target.files].map((file) => {
    const parts = (file.webkitRelativePath || file.name).split('/');
    return { file, group: parts.length > 1 ? parts[0] : LOOSE_GROUP, path: parts.slice(1).join('/') || file.name };
  }));
  e.target.value = '';
});

// Drag & drop of files and folders
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
document.addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.body.classList.add('dragging-files');
});
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dragging-files'); });
document.addEventListener('drop', async (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  document.body.classList.remove('dragging-files');
  const dtItems = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
  // Handles must be requested during the drop event; they let Reload read the files again later.
  const handlePromises = dtItems[0]?.getAsFileSystemHandle ? dtItems.map((i) => i.getAsFileSystemHandle().catch(() => null)) : null;
  const entries = dtItems.map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  const out = [];
  if (handlePromises) {
    const handles = (await Promise.all(handlePromises)).filter(Boolean);
    if (handles.length) {
      const dirsH = handles.filter((h) => h.kind === 'directory');
      const groupH = dirsH.length > 1 ? dirsH.map((h) => h.name).join(' + ') : null;
      for (const h of handles) {
        if (h.kind === 'directory') await walkHandle(h, groupH ? h.name + '/' : '', groupH || h.name, out, 0);
        else if (kindOf(h.name)) out.push({ file: await h.getFile(), group: LOOSE_GROUP, path: h.name, src: h });
      }
      addFiles(out);
      return;
    }
  }
  if (!entries.length) {
    for (const file of e.dataTransfer.files) out.push({ file, group: LOOSE_GROUP, path: file.name });
  }
  // Several folders dropped together (e.g. "PDF" and "STEP") form one group, so they pair.
  const dirs = entries.filter((en) => en.isDirectory);
  const dropGroup = dirs.length > 1 ? dirs.map((en) => en.name).join(' + ') : null;
  for (const entry of entries) {
    if (entry.isDirectory) await walkEntry(entry, dropGroup ? entry.name + '/' : '', dropGroup || entry.name, out, 0);
    else if (kindOf(entry.name)) out.push({ file: await entryFile(entry), group: LOOSE_GROUP, path: entry.name, src: entry });
  }
  addFiles(out);
});
const entryFile = (entry) => new Promise((res, rej) => entry.file(res, rej));
async function walkEntry(dir, prefix, group, out, depth) {
  const reader = dir.createReader();
  for (;;) {
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const en of batch) {
      if (en.isFile) { if (kindOf(en.name)) out.push({ file: await entryFile(en), group, path: prefix + en.name, src: en }); }
      else if (depth < 8 && !en.name.startsWith('.')) await walkEntry(en, prefix + en.name + '/', group, out, depth + 1);
    }
  }
}

/* ======================================================================
   Tabs: click, middle-click, context menu, drag to reorder
   ====================================================================== */
tabsEl.addEventListener('click', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  const id = +tab.dataset.id;
  if (e.target.closest('.tab-close')) closeItems([id]); else activate(id);
});
tabsEl.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
tabsEl.addEventListener('auxclick', (e) => {
  const tab = e.target.closest('.tab');
  if (tab && e.button === 1) closeItems([+tab.dataset.id]);
});
tabsEl.addEventListener('wheel', (e) => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { tabsEl.scrollLeft += e.deltaY; e.preventDefault(); }
}, { passive: false });
$('btnTabsLeft').onclick = () => tabsEl.scrollBy({ left: -tabsEl.clientWidth * 0.8, behavior: 'smooth' });
$('btnTabsRight').onclick = () => tabsEl.scrollBy({ left: tabsEl.clientWidth * 0.8, behavior: 'smooth' });

let dragId = null;
tabsEl.addEventListener('dragstart', (e) => {
  const tab = e.target.closest('.tab');
  if (!tab) return;
  dragId = +tab.dataset.id;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData('text/x-spv-tab', String(dragId));
  tab.classList.add('dragging');
});
tabsEl.addEventListener('dragover', (e) => {
  if (dragId == null) return;
  e.preventDefault();
  const tab = e.target.closest('.tab');
  tabsEl.querySelectorAll('.drop-before,.drop-after').forEach((t) => t.classList.remove('drop-before', 'drop-after'));
  if (!tab || +tab.dataset.id === dragId) return;
  const r = tab.getBoundingClientRect();
  tab.classList.add(e.clientX < r.left + r.width / 2 ? 'drop-before' : 'drop-after');
});
tabsEl.addEventListener('drop', (e) => {
  if (dragId == null) return;
  e.preventDefault();
  const tab = e.target.closest('.tab');
  if (tab && +tab.dataset.id !== dragId) {
    const before = tab.classList.contains('drop-before');
    const from = items.findIndex((i) => i.id === dragId);
    const [moved] = items.splice(from, 1);
    let to = items.findIndex((i) => i.id === +tab.dataset.id);
    if (!before) to++;
    items.splice(to, 0, moved);
  }
  dragId = null;
  renderTabs(); renderSidebar();
});
tabsEl.addEventListener('dragend', () => { dragId = null; renderTabs(); });

const menu = $('ctxMenu');
function showMenu(x, y, entries) {
  menu.innerHTML = entries.map((en, i) => (en === '-' ? '<hr>' : `<button data-i="${i}">${esc(en[0])}</button>`)).join('');
  menu.hidden = false;
  const r = menu.getBoundingClientRect();
  menu.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  menu.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  menu.onclick = (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    hideMenu();
    entries[+b.dataset.i][1]();
  };
}
const hideMenu = () => { menu.hidden = true; };
document.addEventListener('mousedown', (e) => { if (!menu.contains(e.target)) hideMenu(); });

function itemMenu(e, it) {
  e.preventDefault();
  const idx = items.indexOf(it);
  showMenu(e.clientX, e.clientY, [
    ['Close', () => closeItems([it.id])],
    ['Close others', () => closeItems(items.filter((i) => i !== it).map((i) => i.id))],
    ['Close tabs to the right', () => closeItems(items.slice(idx + 1).map((i) => i.id))],
    [`Close folder "${it.group}"`, () => closeItems(items.filter((i) => i.group === it.group).map((i) => i.id))],
    '-',
    ['Mark OK', () => { if (reviewOf(it).s !== 'ok') setReview(it, 'ok'); }],
    ['Mark issue', () => { activate(it.id); if (reviewOf(it).s !== 'issue') setReview(it, 'issue'); }],
    ['Clear mark', () => { const s = reviewOf(it).s; if (s) setReview(it, s); }],
  ]);
}
tabsEl.addEventListener('contextmenu', (e) => {
  const tab = e.target.closest('.tab');
  if (tab) itemMenu(e, items.find((i) => i.id === +tab.dataset.id));
});

/* ======================================================================
   Sidebar events
   ====================================================================== */
$('docList').addEventListener('click', (e) => {
  const item = e.target.closest('.doc-item');
  if (item) {
    if (e.target.closest('.x')) closeItems([+item.dataset.id]); else activate(+item.dataset.id);
    return;
  }
  const head = e.target.closest('.group-head');
  if (head) {
    const g = head.parentElement.dataset.group;
    if (e.target.closest('.group-close')) closeItems(items.filter((i) => i.group === g).map((i) => i.id));
    else { if (collapsedGroups.has(g)) collapsedGroups.delete(g); else collapsedGroups.add(g); renderSidebar(); }
  }
});
$('docList').addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.doc-item');
  if (row) itemMenu(e, items.find((i) => i.id === +row.dataset.id));
});
$('docList').addEventListener('auxclick', (e) => {
  const row = e.target.closest('.doc-item');
  if (row && e.button === 1) closeItems([+row.dataset.id]);
});
$('filterInput').addEventListener('input', renderSidebar);
$('statusChips').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  settings.filter = b.dataset.f;
  saveSettings();
  renderSidebar();
});
$('btnSortTabs').onclick = () => {
  items.sort((a, b) => collator.compare(a.group, b.group) || collator.compare(a.name, b.name));
  renderTabs(); renderSidebar();
};
$('btnCloseAll').onclick = () => { if (items.length && confirm(`Close all ${items.length} parts?`)) closeItems(items.map((i) => i.id)); };
$('btnExport').onclick = exportReview;

// The part list is either full, or collapsed to a slim strip of status marks.
const narrow = matchMedia('(max-width: 900px)');
let sidebarOpen = settings.sidebar && !narrow.matches;
function applySidebar() {
  document.body.classList.toggle('rail-mode', !sidebarOpen);
  document.documentElement.style.setProperty('--sidebar-w', clamp(settings.sidebarWidth || 280, 200, 560) + 'px');
}
function toggleSidebar(open = !sidebarOpen) {
  sidebarOpen = open;
  if (!narrow.matches) { settings.sidebar = open; saveSettings(); }
  applySidebar();
}
narrow.addEventListener('change', () => { sidebarOpen = settings.sidebar && !narrow.matches; applySidebar(); });
$('btnCollapse').onclick = () => toggleSidebar(false);
$('btnExpand').onclick = () => toggleSidebar(true);
$('railList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-id]');
  if (b) activate(+b.dataset.id);
});
$('railList').addEventListener('contextmenu', (e) => {
  const b = e.target.closest('[data-id]');
  if (b) itemMenu(e, items.find((i) => i.id === +b.dataset.id));
});
// In a narrow window the full list floats over the drawing: close it after picking a part.
$('docList').addEventListener('click', (e) => {
  if (narrow.matches && e.target.closest('.doc-item') && !e.target.closest('.x')) toggleSidebar(false);
});
$('sidebarResize').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const h = e.currentTarget;
  h.setPointerCapture(e.pointerId);
  document.body.classList.add('resizing');
  const left = $('sidebar').getBoundingClientRect().left;
  const move = (ev) => { settings.sidebarWidth = Math.round(clamp(ev.clientX - left, 200, 560)); applySidebar(); };
  const up = () => {
    h.removeEventListener('pointermove', move);
    h.removeEventListener('pointerup', up);
    document.body.classList.remove('resizing');
    saveSettings();
  };
  h.addEventListener('pointermove', move);
  h.addEventListener('pointerup', up);
});
$('sidebarResize').addEventListener('dblclick', () => { settings.sidebarWidth = 280; saveSettings(); applySidebar(); });

function renderRail() {
  let ok = 0, issue = 0, out = '', lastGroup = null;
  items.forEach((it, i) => {
    const s = reviewOf(it).s;
    if (s === 'ok') ok++; else if (s === 'issue') issue++;
    if (it.group !== lastGroup && lastGroup !== null) out += '<div class="rail-sep"></div>';
    lastGroup = it.group;
    out += `<button class="rail-item${it.id === activeId ? ' active' : ''}" data-id="${it.id}" style="--group-color:${colorFor(it.group)}" title="${esc(tooltip(it))}">` +
      markHtml(it) + `<span>${i + 1}</span></button>`;
  });
  $('railList').innerHTML = out;
  $('railProgress').firstChild.style.height = items.length ? ((ok + issue) / items.length * 100) + '%' : '0';
  $('railList').querySelector('.active')?.scrollIntoView({ block: 'nearest' });
}

/* ======================================================================
   Quick switcher (Ctrl+K)
   ====================================================================== */
const sw = { list: [], sel: 0 };
function openSwitcher() {
  if (!items.length) return;
  $('switcher').hidden = false;
  $('switcherInput').value = '';
  renderSwitcher();
  $('switcherInput').focus();
}
const closeSwitcher = () => { $('switcher').hidden = true; };
function renderSwitcher() {
  const q = $('switcherInput').value.trim().toLowerCase();
  sw.list = items.filter((it) => !q || (it.name + ' ' + it.group).toLowerCase().includes(q));
  sw.sel = clamp(sw.sel, 0, Math.max(0, sw.list.length - 1));
  const hl = (s) => {
    if (!q) return esc(s);
    const i = s.toLowerCase().indexOf(q);
    return i < 0 ? esc(s) : esc(s.slice(0, i)) + '<mark>' + esc(s.slice(i, i + q.length)) + '</mark>' + esc(s.slice(i + q.length));
  };
  $('switcherList').innerHTML = sw.list.map((it, i) =>
    `<div class="sw-item${i === sw.sel ? ' sel' : ''}" data-i="${i}" style="--group-color:${colorFor(it.group)}">` +
    `<span class="dot"></span>${markHtml(it)}<span class="name">${hl(it.name)}</span>${kindsHtml(it)}<span class="grp">${esc(it.group)}</span></div>`,
  ).join('') || '<div class="none">No matching parts</div>';
  $('switcherList').querySelector('.sel')?.scrollIntoView({ block: 'nearest' });
}
$('switcherInput').addEventListener('input', () => { sw.sel = 0; renderSwitcher(); });
$('switcherInput').addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown') { sw.sel++; renderSwitcher(); e.preventDefault(); }
  else if (e.key === 'ArrowUp') { sw.sel--; renderSwitcher(); e.preventDefault(); }
  else if (e.key === 'Enter') { const it = sw.list[sw.sel]; closeSwitcher(); if (it) activate(it.id); }
  else if (e.key === 'Escape') closeSwitcher();
});
$('switcherList').addEventListener('click', (e) => {
  const row = e.target.closest('.sw-item');
  if (!row) return;
  const it = sw.list[+row.dataset.i];
  closeSwitcher();
  if (it) activate(it.id);
});
$('switcher').addEventListener('mousedown', (e) => { if (e.target === $('switcher')) closeSwitcher(); });

/* ======================================================================
   Toolbar & pane events
   ====================================================================== */
$('btnOpenFiles').onclick = $('emptyOpenFiles').onclick = openFiles;
$('btnReload').onclick = () => reloadFiles(false);
$('btnOpenFolder').onclick = $('emptyOpenFolder').onclick = openFolder;
$('btnSidebar').onclick = () => toggleSidebar();
$('btnSwitcher').onclick = openSwitcher;
$('viewPdf').onclick = () => setView('pdf');
$('viewSplit').onclick = () => setView('split');
$('view3d').onclick = () => setView('3d');
$('btnPrev').onclick = $('flipPrev').onclick = () => pageStep(-1);
$('btnNext').onclick = $('flipNext').onclick = () => pageStep(1);
$('pageInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { goToPage(parseInt(e.target.value, 10) || 1); e.target.blur(); }
  if (e.key === 'Escape') e.target.blur();
});
$('pageInput').addEventListener('blur', updatePageUI);
$('pageInput').addEventListener('focus', (e) => e.target.select());
$('modeScroll').onclick = () => setPdfMode('scroll');
$('modeSingle').onclick = () => setPdfMode('single');
$('zoomSelect').onchange = (e) => { if (e.target.value !== 'custom') setZoom(e.target.value); };
$('btnZoomIn').onclick = () => zoomBy(1.25);
$('btnZoomOut').onclick = () => zoomBy(1 / 1.25);
$('btnRotate').onclick = rotatePdf;
function rotatePdf() {
  const it = active();
  if (!it?.pdf) return;
  savePdfPosition(it);
  it.pdf.rotation = (it.pdf.rotation + 90) % 360;
  it.pdf.frac = null;
  relayout();
}
$('btnDim').onclick = () => { settings.dim = !settings.dim; saveSettings(); applyTheme(); updateToolbar(); };
$('btnTheme').onclick = () => {
  settings.theme = { system: 'light', light: 'dark', dark: 'system' }[settings.theme];
  saveSettings();
  applyTheme();
};
$('btnOk').onclick = () => setReview(active(), 'ok');
$('btnIssue').onclick = () => setReview(active(), 'issue');
$('btnNextUnchecked').onclick = nextUnchecked;

document.querySelectorAll('.step-tools [data-view]').forEach((b) => { b.onclick = () => stepView.setView(b.dataset.view, true); });
$('btnFit').onclick = () => stepView.fit();
$('btnEdges').onclick = toggleEdges;
function toggleEdges() { settings.edges = !stepView.showEdges; saveSettings(); stepView.setEdges(settings.edges); updateToolbar(); }
$('btnInspect').onclick = () => setInspecting(!stepView.inspecting);
$('navSelect').innerHTML = Object.entries(NAV_SCHEMES).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join('');
$('navSelect').onchange = (e) => {
  settings.nav = e.target.value;
  settings.reverseWheel = null; // back to that program's own wheel direction
  saveSettings();
  stepView.setNavigation(settings.nav, wheelReversed());
  updateToolbar();
  toast(NAV_SCHEMES[settings.nav].hint);
};
$('btnWheel').onclick = () => {
  settings.reverseWheel = !wheelReversed();
  saveSettings();
  stepView.setNavigation(settings.nav, settings.reverseWheel);
  updateToolbar();
  toast(settings.reverseWheel ? 'Wheel: roll forward to zoom out' : 'Wheel: roll forward to zoom in');
};
// Arrow keys rotate the model (SolidWorks style) while the pointer is over it.
let overModel = false;
$('stepPane').addEventListener('pointerenter', () => { overModel = true; });
$('stepPane').addEventListener('pointerleave', () => { overModel = false; });
$('btnUp').onclick = () => {
  settings.upAxis = stepView.upAxis === 'z' ? 'y' : 'z';
  saveSettings();
  stepView.setUpAxis(settings.upAxis);
  updateToolbar();
};

// Split divider
const divider = $('divider');
divider.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  divider.classList.add('dragging');
  panes.classList.add('dragging');
  const rect = panes.getBoundingClientRect();
  const move = (ev) => {
    settings.split = clamp((ev.clientX - rect.left) / rect.width, 0.15, 0.85);
    applySplit();
  };
  const up = () => {
    divider.removeEventListener('pointermove', move);
    divider.removeEventListener('pointerup', up);
    divider.classList.remove('dragging');
    panes.classList.remove('dragging');
    saveSettings();
  };
  divider.addEventListener('pointermove', move);
  divider.addEventListener('pointerup', up);
});
divider.addEventListener('dblclick', () => { settings.split = 0.5; saveSettings(); applySplit(); });

/* ======================================================================
   Keyboard shortcuts
   ====================================================================== */
function cycleTab(d) {
  if (!items.length) return;
  const i = items.findIndex((x) => x.id === activeId);
  activate(items[(i + d + items.length) % items.length].id);
}

document.addEventListener('keydown', (e) => {
  if (!$('switcher').hidden) return;
  const k = e.key;
  const ctrl = e.ctrlKey || e.metaKey;
  const typing = /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName);
  if (k === 'F5') { e.preventDefault(); reloadFiles(false); return; } // reload changed files, not the page

  if (ctrl && !e.altKey) {
    const lk = k.toLowerCase();
    if (lk === 'o') { e.preventDefault(); if (e.shiftKey) openFolder(); else openFiles(); return; }
    if (lk === 'r' && !e.shiftKey) { e.preventDefault(); reloadFiles(false); return; }
    if (lk === 'k' || lk === 'p') { e.preventDefault(); openSwitcher(); return; }
    if (lk === 'b') { e.preventDefault(); toggleSidebar(); return; }
    // SolidWorks standard views: Ctrl+1 front … Ctrl+7 iso, Ctrl+8 normal to selection
    if (/^[1-8]$/.test(k) && active()?.step && effectiveView(active()) !== 'pdf' && !e.shiftKey) {
      e.preventDefault();
      if (k === '8') { if (!stepView.normalToSelection()) toast('Select a flat face, hole or circle first (Inspect)'); }
      else stepView.setView(['front', 'back', 'left', 'right', 'top', 'bottom', 'iso'][+k - 1], true);
      return;
    }
    if (active() && effectiveView(active()) !== '3d') {
      if (k === '=' || k === '+') { e.preventDefault(); zoomBy(1.25); return; }
      if (k === '-') { e.preventDefault(); zoomBy(1 / 1.25); return; }
      if (k === '0') { e.preventDefault(); setZoom('fit-page'); return; }
    }
    return;
  }
  if (e.altKey && !ctrl) {
    if (k === 'ArrowRight') { e.preventDefault(); cycleTab(1); return; }
    if (k === 'ArrowLeft') { e.preventDefault(); cycleTab(-1); return; }
    if (k.toLowerCase() === 'w') { e.preventDefault(); if (activeId) closeItems([activeId]); return; }
    return;
  }
  if (typing) return;
  if (k === 'Escape') {
    hideMenu();
    if (stepView.sel.length) stepView.clearSelection();
    else if (stepView.inspecting) setInspecting(false);
    return;
  }
  const it = active();
  if (!it) return;
  const view = effectiveView(it);
  const single = settings.pdfMode === 'single';
  switch (k) {
    case '1': setView('pdf'); break;
    case '2': setView('split'); break;
    case '3': setView('3d'); break;
    case 'c': case 'C': setReview(it, 'ok'); break;
    case 'x': case 'X': setReview(it, 'issue'); e.preventDefault(); break;
    case 'n': case 'N': nextUnchecked(); break;
    case 's': case 'S': setPdfMode('scroll'); break;
    case 'p': case 'P': setPdfMode('single'); break;
    case 'r': case 'R': rotatePdf(); break;
    case 'i': case 'I': $('btnDim').click(); break;
    case 'f': case 'F': stepView.fit(); break;
    case 'e': case 'E': toggleEdges(); break;
    case 'm': case 'M': if (view !== 'pdf') setInspecting(!stepView.inspecting); break;
    case '0': stepView.setView('iso', true); break;
    case 'ArrowUp': case 'ArrowDown':
      if (view === '3d' || (view === 'split' && overModel)) {
        e.preventDefault();
        stepView.rotateView(0, THREE_DEG * (e.shiftKey ? 90 : 15) * (k === 'ArrowUp' ? 1 : -1));
      }
      break;
    case 'ArrowLeft': case 'ArrowRight':
      e.preventDefault();
      if (view === '3d' || (view === 'split' && overModel)) stepView.rotateView(THREE_DEG * (e.shiftKey ? 90 : 15) * (k === 'ArrowLeft' ? 1 : -1), 0);
      else pageStep(k === 'ArrowLeft' ? -1 : 1);
      break;
    case 'PageUp':
      if (view === '3d') break;
      e.preventDefault();
      if (single) pageStep(-1); else viewer.scrollBy(0, -viewer.clientHeight * 0.9);
      break;
    case 'PageDown':
      if (view === '3d') break;
      e.preventDefault();
      if (single) pageStep(1); else viewer.scrollBy(0, viewer.clientHeight * 0.9);
      break;
    case 'Home': if (view !== '3d') { goToPage(1); e.preventDefault(); } break;
    case 'End': if (view !== '3d' && it.pdf) { goToPage(it.pdf.numPages); e.preventDefault(); } break;
    default: return;
  }
});

/* ======================================================================
   Misc: toast, server heartbeat, startup
   ====================================================================== */
let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2800);
}

// The launcher's local server quits a few seconds after the last viewer window closes
// (it knows a window is open from the window's /__live connection, and from its pings).
const WINDOW_ID = Math.random().toString(36).slice(2);
let pingFails = 0;
async function ping() {
  try {
    const r = await fetch('/__ping?id=' + WINDOW_ID, { cache: 'no-store' });
    pingFails = r.ok ? 0 : pingFails + 1;
  } catch { pingFails++; }
  $('serverBanner').hidden = pingFails < 2;
}
if (location.protocol.startsWith('http')) {
  // Open for as long as this window exists: tells the server the window is still there
  // even when Edge pauses this window's timers while it is in the background.
  if (window.EventSource) new EventSource('/__live?id=' + WINDOW_ID);
  // Holding a lock keeps Edge from freezing the page while it's in the background.
  navigator.locks?.request('spv-window-' + WINDOW_ID, () => new Promise(() => {}));
  ping();
  setInterval(ping, 5000);
  addEventListener('pagehide', () => navigator.sendBeacon('/__bye?id=' + WINDOW_ID));
  // Check in right away when the window comes back (e.g. after the PC wakes from sleep).
  addEventListener('pageshow', ping);
  addEventListener('focus', ping);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) ping(); });
}

applySidebar();
applyTheme();
renderTabs();
renderSidebar();
showActive();

// Handy for debugging from the console.
window.spv = { items, settings, reviews, stepView, addFiles, reloadFiles };
