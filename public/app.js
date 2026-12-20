// agents — client
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pad = (n, w = 2) => String(n).padStart(w, '0');

const S = {
  agents: new Map(), order: [], groups: [], defaults: {}, stats: {},
  workspaces: [], teamMeta: {}, questions: [], accounts: [], tools: {}, reopen: null,
  open: [], terms: new Map(), layout: 1, mode: 'now', focus: null, pipelines: new Map(),
  steps: [{ agentId: '', text: '' }, { agentId: '', text: 'Review this output and list any problems:\n{{prev}}' }],
};

// ------------------------------------------------------------------ critters
// Original procedural pixel creatures. An icon is either "critter:<seed>" or an uploaded image file.
// Grid is 16x14; 1 = body, 0 = empty, eyes and legs are drawn on top.
function rng(seed) { let h = 2166136261; for (const c of String(seed)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296; }
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];
function makeCritter(seed) {
  const r = rng(seed);
  return {
    w: pick(r, [8, 10, 10, 12]),            // body width
    h: pick(r, [5, 6, 6, 7]),               // body height
    top: pick(r, ['none', 'ears', 'antenna', 'antennae', 'tuft', 'horns']),
    eye: pick(r, ['dot', 'dot', 'tall', 'wide']),
    gap: pick(r, [2, 3, 4]),                // space between eyes
    arms: r() < 0.6,
    legs: pick(r, [2, 3, 4, 4]),
    mouth: r() < 0.3,
    phase: r() * 6,
  };
}
// state: 'idle' | 'running' | 'exited' | 'spawning' | 'sleeping'
const PALETTE = ['#f2f2f2', '#e8956b', '#e5c15a', '#8fcf8a', '#6fc3c9', '#7fa7e8', '#b493e0', '#e88aa8', '#a0a0a0'];
function drawCritter(cv, c, state = 'idle', t = 0, color) {
  const ctx = cv.getContext('2d'); const W = cv.width, H = cv.height;
  ctx.clearRect(0, 0, W, H);
  const run = state === 'running' || state === 'spawning', dead = state === 'exited';
  const fg = dead ? '#555' : (color || '#f2f2f2'), bg = '#000';
  const bob = run ? (Math.sin(t / 110 + c.phase) > 0 ? 1 : 0) : 0;
  const x0 = Math.floor((W - c.w) / 2), y0 = 13 - 2 - c.h - bob; // leave 2 rows for legs
  const px = (x, y, col = fg) => { ctx.fillStyle = col; ctx.fillRect(x, y, 1, 1); };
  const rect = (x, y, w, h, col = fg) => { ctx.fillStyle = col; ctx.fillRect(x, y, w, h); };
  // body with clipped corners
  rect(x0, y0, c.w, c.h); px(x0, y0, bg); px(x0 + c.w - 1, y0, bg);
  // top features
  const cx = x0 + c.w / 2;
  if (c.top === 'ears') { rect(x0, y0 - 2, 2, 2); rect(x0 + c.w - 2, y0 - 2, 2, 2); }
  if (c.top === 'antenna') { rect(Math.floor(cx), y0 - 2, 1, 2); px(Math.floor(cx), y0 - 3); }
  if (c.top === 'antennae') { px(x0 + 2, y0 - 1); px(x0 + 1, y0 - 2); px(x0 + c.w - 3, y0 - 1); px(x0 + c.w - 2, y0 - 2); }
  if (c.top === 'tuft') { px(Math.floor(cx) - 1, y0 - 1); px(Math.floor(cx), y0 - 1); px(Math.floor(cx), y0 - 2); }
  if (c.top === 'horns') { px(x0 + 1, y0 - 1); px(x0 + c.w - 2, y0 - 1); }
  // arms
  if (c.arms) { const ay = y0 + Math.floor(c.h / 2) - (run && bob ? 1 : 0); px(x0 - 1, ay); px(x0 + c.w, ay); if (c.w >= 10) { px(x0 - 1, ay + 1); px(x0 + c.w, ay + 1); } }
  // eyes (cut-outs)
  const ey = y0 + Math.max(1, Math.floor(c.h / 2) - 1);
  const ex1 = Math.floor(cx - c.gap / 2) - 1, ex2 = Math.ceil(cx + c.gap / 2);
  const blink = state === 'sleeping' || !run && !dead && Math.sin(t / 1300 + c.phase * 3) > 0.985;
  if (dead) { for (const ex of [ex1, ex2]) { px(ex, ey, bg); px(ex - 1, ey - 1, bg); px(ex + 1, ey - 1, bg); px(ex - 1, ey + 1, bg); px(ex + 1, ey + 1, bg); } }
  else if (blink) { rect(ex1 - (c.eye === 'wide' ? 1 : 0), ey + 1, c.eye === 'wide' ? 2 : 1, 1, bg); rect(ex2, ey + 1, c.eye === 'wide' ? 2 : 1, 1, bg); }
  else {
    const ew = c.eye === 'wide' ? 2 : 1, eh = c.eye === 'tall' ? 2 : (c.eye === 'wide' ? 1 : 2);
    rect(ex1 - (ew - 1), ey, ew, eh, bg); rect(ex2, ey, ew, eh, bg);
  }
  if (c.mouth && !dead) rect(Math.floor(cx) - 1, ey + 3 < y0 + c.h ? ey + 3 : ey + 2, 2, 1, bg);
  // legs
  const by = y0 + c.h;
  const n = c.legs, span = c.w - 2;
  for (let i = 0; i < n; i++) {
    const lx = x0 + 1 + Math.round(i * (span - 1) / (n - 1));
    const lift = run && ((i + Math.floor(t / 140)) % 2 === 0) ? 1 : 0;
    rect(lx, by, 1, 2 - lift + bob);
  }
}
const critterCache = new Map();
function critterUrl(seed, state = 'idle', color) {
  const k = seed + '|' + state + '|' + color;
  if (!critterCache.has(k)) { const cv = document.createElement('canvas'); cv.width = 16; cv.height = 14; drawCritter(cv, makeCritter(seed), state, 0, color); critterCache.set(k, cv.toDataURL()); }
  return critterCache.get(k);
}
const iconOf = (a) => a.portrait || `critter:${a.id}`;
const isCritter = (icon) => !icon || icon.startsWith('critter:');
const critterSeed = (icon) => icon.slice(8);
const isAI = (a) => a.kind !== 'shell' && a.kind !== 'process';
const uiState = (s) => s === 'working' ? 'running' : s;
const roleMark = (a) => a.role === 'manager' ? '<span class="role" title="manager">★</span>' : a.role === 'secretary' ? '<span class="role" title="secretary">✎</span>' : '';
// "opus-5-5 · high" style label; null when nothing is known.
const modelLabel = (a) => { const m = (a.model || '').replace(/^claude-/, ''); return m || a.effort ? [m || 'model ?', a.effort ? `effort ${a.effort}` : ''].filter(Boolean).join(' · ') : null; };
window.modelLabel = modelLabel;
const label = (a) => { const st = uiState(a.status); return !a.activity || a.activity === st || a.activity === a.status ? st : `${st} · ${a.activity}`; };

// logo
(function logo(t) { drawCritter($('#logo'), makeCritter('agents-logo-7'), [...S.agents.values()].some(a => a.status === 'working') ? 'running' : 'idle', t); requestAnimationFrame(logo); })(0);

// ------------------------------------------------------------------ socket
let ws;
function connect() {
  ws = new WebSocket(`ws://${location.host}/ws`);
  ws.onopen = () => { $('#conn').className = 'ok'; $('#conn').textContent = '● connected'; };
  ws.onclose = () => { $('#conn').className = ''; $('#conn').textContent = '○ disconnected, retrying'; setTimeout(connect, 1500); };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
}
const send = (m) => ws?.readyState === 1 && ws.send(JSON.stringify(m));

function handle(m) {
  window.HooksUI?.onMessage(m);
  window.TeamsUI?.onMessage(m);
  window.Profile?.onMessage(m);
  window.Floor?.onMessage(m);
  window.Accounts?.onMessage(m);
  switch (m.type) {
    case 'hello':
      S.agents.clear(); S.order = [];
      m.agents.forEach(upsert);
      S.groups = m.departments; S.defaults = m.defaults; S.stats = m.stats; S.workspaces = m.workspaces || []; S.teamMeta = m.teamMeta || {}; S.questions = m.questions || []; S.tools = m.tools || {}; S.projectsHome = m.projectsHome;
      $('#log').innerHTML = ''; m.log.forEach(addLog);
      m.pipelines.forEach(p => S.pipelines.set(p.id, p));
      $('#hostTxt').textContent = `${m.defaults.host} · ${m.defaults.shell}`;
      fillForms(); renderAll(); $('.deck-empty')?.remove(); emptyDeck();
      for (const id of S.open) if (S.agents.has(id)) { S.terms.get(id)?.term.reset(); send({ type: 'subscribe', id }); }
      break;
    // restart and move replace the agent under the same id: bring its terminal back
    case 'agent': upsert(m.agent); renderAll(); if (S.reopen === m.agent.id) { S.reopen = null; if (!S.open.length) openTerm(m.agent.id); } break;
    case 'workspaces': S.workspaces = m.workspaces; break;
    case 'teamMeta': S.teamMeta = m.teamMeta; break;
    case 'questions': S.questions = m.questions; break;
    case 'notice': showNotice(m.title, m.text); break;
    case 'removed': if (S.open.includes(m.id)) S.reopen = m.id; S.agents.delete(m.id); S.order = S.order.filter(x => x !== m.id); closeTerm(m.id); renderAll(); break;
    case 'replay': { const t = S.terms.get(m.id); if (t) { t.term.reset(); t.term.write(m.d); } break; }
    case 'out': S.terms.get(m.id)?.term.write(m.d); break;
    case 'log': addLog(m.entry); break;
    case 'stats': S.stats = m.stats; renderHud(); break;
    case 'pipeline': S.pipelines.set(m.pipeline.id, m.pipeline); renderPipes(); break;
  }
}
function upsert(a) { if (!S.agents.has(a.id)) S.order.push(a.id); S.agents.set(a.id, a); }

// ------------------------------------------------------------------ images
const imgDims = new Map();
const imageUrl = (f) => `/portraits/${encodeURIComponent(f)}`;
function withDims(url, cb) {
  const d = imgDims.get(url);
  if (d && !Array.isArray(d)) return cb(d);
  if (d) return d.push(cb);
  imgDims.set(url, [cb]);
  const im = new Image();
  im.onload = () => { const q = imgDims.get(url); const dims = { w: im.naturalWidth, h: im.naturalHeight }; imgDims.set(url, dims); q.forEach(f => f(dims)); };
  im.onerror = () => imgDims.delete(url);
  im.src = url;
}
function placeImage(el, file, fx = 50, fy = 40, zoom = 100) {
  const url = imageUrl(file);
  const W = el.clientWidth || parseFloat(getComputedStyle(el).width), H = el.clientHeight || parseFloat(getComputedStyle(el).height);
  withDims(url, ({ w, h }) => {
    const s = Math.max(W / w, H / h) * zoom / 100, dw = w * s, dh = h * s;
    el.style.backgroundImage = `url("${url}")`;
    el.style.backgroundSize = `${dw}px ${dh}px`;
    el.style.backgroundPosition = `${Math.min(0, Math.max(W - dw, W / 2 - fx / 100 * dw))}px ${Math.min(0, Math.max(H - dh, H / 2 - fy / 100 * dh))}px`;
    el.classList.add('has-img');
  });
}
function applyAvatar(el, a) {
  const icon = iconOf(a);
  el.className = 'av';
  if (isCritter(icon)) { el.classList.add('critter'); el.style.backgroundImage = `url(${critterUrl(critterSeed(icon), uiState(a.status) === 'exited' ? 'exited' : 'idle', a.color)})`; el.style.backgroundSize = ''; el.style.backgroundPosition = ''; }
  else placeImage(el, icon, a.pfx, a.pfy, a.pzoom);
}
async function uploadImage(file) {
  const r = await fetch(`/api/portraits?name=${encodeURIComponent(file.name || 'pasted.png')}`, { method: 'POST', headers: { 'Content-Type': file.type || 'image/png' }, body: file });
  if (!r.ok) throw new Error('upload failed');
  return (await r.json()).file;
}
const imageFrom = (dt) => [...(dt?.files || [])].find(f => f.type.startsWith('image/')) || [...(dt?.items || [])].map(i => i.kind === 'file' && i.type.startsWith('image/') ? i.getAsFile() : null).find(Boolean);

// ------------------------------------------------------------------ palette
function renderPalette(box, get, set) {
  box.innerHTML = PALETTE.map(c => `<button class="sw" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('') + '<input type="color" class="sw custom" title="Custom color">';
  box.addEventListener('click', (e) => { const b = e.target.closest('button.sw'); if (!b) return; set(b.dataset.c); syncPalette(box, b.dataset.c); });
  box.querySelector('.custom').addEventListener('input', (e) => { set(e.target.value); syncPalette(box, e.target.value); });
}
function syncPalette(box, c) { box.querySelectorAll('button.sw').forEach(b => b.classList.toggle('on', b.dataset.c.toLowerCase() === String(c).toLowerCase())); box.querySelector('.custom').value = /^#[0-9a-f]{6}$/i.test(c) ? c : '#f2f2f2'; }

// ------------------------------------------------------------------ icon editor
const IC = { id: null, icon: '', fx: 50, fy: 40, zoom: 100, seeds: [], color: '#f2f2f2' };
async function openIcon(id) {
  const a = S.agents.get(id); if (!a) return;
  Object.assign(IC, { id, icon: iconOf(a), fx: a.pfx ?? 50, fy: a.pfy ?? 40, zoom: a.pzoom ?? 100, color: a.color || '#f2f2f2' });
  IC.seeds = [a.id, ...Array.from({ length: 15 }, () => Math.random().toString(36).slice(2, 8))];
  if (isCritter(IC.icon) && !IC.seeds.includes(critterSeed(IC.icon))) IC.seeds[1] = critterSeed(IC.icon);
  $('#icName').textContent = a.name;
  $('#iconModal').classList.add('show');
  renderCritterChoices(); syncPalette($('#icPalette'), IC.color); await loadLibrary(); drawEditor();
}
function renderCritterChoices() {
  const box = $('#icCritters'); box.innerHTML = '';
  for (const seed of IC.seeds) {
    const cv = document.createElement('canvas'); cv.width = 16; cv.height = 14; cv.dataset.seed = seed;
    drawCritter(cv, makeCritter(seed), 'idle', 0, IC.color); box.appendChild(cv);
  }
}
async function loadLibrary() {
  const files = await fetch('/api/portraits').then(r => r.json()).catch(() => []);
  $('#icLib').innerHTML = files.length ? files.map(f => `<div class="th" data-f="${esc(f)}" title="${esc(f)}" style="background-image:url('${imageUrl(f)}')"></div>`).join('') : `<div class="empty">none yet</div>`;
}
function drawEditor() {
  const img = $('#icImg');
  $('#icZoom').disabled = isCritter(IC.icon); $('#icZoom').value = IC.zoom;
  $$('#icCritters canvas').forEach(c => c.classList.toggle('on', IC.icon === 'critter:' + c.dataset.seed));
  $$('#icLib .th').forEach(t => t.classList.toggle('on', t.dataset.f === IC.icon));
  if (isCritter(IC.icon)) {
    img.style.backgroundImage = `url(${critterUrl(critterSeed(IC.icon), 'idle', IC.color)})`; img.style.backgroundSize = '128px auto'; img.style.backgroundPosition = 'center'; img.style.imageRendering = 'pixelated';
  } else { img.style.imageRendering = ''; placeImage(img, IC.icon, IC.fx, IC.fy, IC.zoom); }
}
async function useUploaded(file) { IC.icon = await uploadImage(file); IC.fx = 50; IC.fy = 40; IC.zoom = 100; await loadLibrary(); drawEditor(); }
renderPalette($('#icPalette'), () => IC.color, (c) => { IC.color = c; renderCritterChoices(); drawEditor(); });
$('#icCritters').addEventListener('click', (e) => { const c = e.target.closest('canvas'); if (c) { IC.icon = 'critter:' + c.dataset.seed; drawEditor(); } });
$('#icLib').addEventListener('click', (e) => { const t = e.target.closest('.th'); if (t) { IC.icon = t.dataset.f; IC.fx = 50; IC.fy = 40; IC.zoom = 100; drawEditor(); } });
$('#icFile').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) await useUploaded(f); });
const drop = $('#icDrop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', async (e) => { e.preventDefault(); drop.classList.remove('over'); const f = imageFrom(e.dataTransfer); if (f) await useUploaded(f); });
document.addEventListener('paste', async (e) => {
  const f = imageFrom(e.clipboardData); if (!f) return;
  if ($('#iconModal').classList.contains('show')) { e.preventDefault(); await useUploaded(f); }
  else if ($('#spawnModal').classList.contains('show')) { e.preventDefault(); SP.icon = await uploadImage(f); drawSpawnIcon(); }
  else { const hov = $('.cell[data-id]:hover'); if (hov) { e.preventDefault(); setIconFromFile(hov.dataset.id, f); } }
});
$('#icZoom').addEventListener('input', (e) => { IC.zoom = +e.target.value; drawEditor(); });
$('#icPreview').addEventListener('wheel', (e) => { if (isCritter(IC.icon)) return; e.preventDefault(); IC.zoom = Math.max(100, Math.min(400, IC.zoom - Math.sign(e.deltaY) * 10)); drawEditor(); }, { passive: false });
$('#icPreview').addEventListener('pointerdown', (e) => {
  if (isCritter(IC.icon)) return;
  const d = imgDims.get(imageUrl(IC.icon)); if (!d || Array.isArray(d)) return;
  const el = $('#icPreview'); el.setPointerCapture(e.pointerId);
  const s = Math.max(el.clientWidth / d.w, el.clientHeight / d.h) * IC.zoom / 100, dw = d.w * s, dh = d.h * s;
  let lx = e.clientX, ly = e.clientY;
  const move = (ev) => { IC.fx = Math.max(0, Math.min(100, IC.fx - (ev.clientX - lx) / dw * 100)); IC.fy = Math.max(0, Math.min(100, IC.fy - (ev.clientY - ly) / dh * 100)); lx = ev.clientX; ly = ev.clientY; drawEditor(); };
  const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); };
  el.addEventListener('pointermove', move); el.addEventListener('pointerup', up);
});
$('#icCancel').onclick = () => $('#iconModal').classList.remove('show');
$('#icSave').onclick = () => {
  const a = S.agents.get(IC.id);
  const portrait = IC.icon === `critter:${a.id}` ? '' : IC.icon;
  send({ type: 'update', id: IC.id, patch: { portrait, color: IC.color, pfx: Math.round(IC.fx * 10) / 10, pfy: Math.round(IC.fy * 10) / 10, pzoom: IC.zoom } });
  $('#iconModal').classList.remove('show');
};
async function setIconFromFile(id, f) {
  const file = await uploadImage(f);
  send({ type: 'update', id, patch: { portrait: file, pfx: 50, pfy: 40, pzoom: 100 } });
  setTimeout(() => openIcon(id), 150);
}

// ------------------------------------------------------------------ rendering
function renderAll() { renderHud(); renderRoster(); renderCells(); window.Floor?.sync(); renderTargets(); renderSteps(); renderDeckHeaders(); renderPipes(); }
function renderHud() {
  const all = [...S.agents.values()];
  $('#cTotal').textContent = all.length;
  $('#cWork').textContent = all.filter(a => a.status === 'working').length;
  $('#cIdle').textContent = all.filter(a => a.status === 'idle').length;
  $('#cExit').textContent = all.filter(a => a.status === 'exited').length;
  $('#cDone').textContent = S.stats.completed || 0;
}
function byGroup() {
  const g = new Map();
  for (const id of S.order) { const a = S.agents.get(id); if (!a) continue; if (!g.has(a.dept)) g.set(a.dept, []); g.get(a.dept).push(a); }
  return new Map([...g].sort(([a], [b]) => a.localeCompare(b)));
}
function renderRoster() {
  const g = byGroup();
  $('#rosterCount').textContent = S.agents.size || '';
  let h = '';
  for (const [grp, list] of g) {
    h += `<div class="group-h" data-group="${esc(grp)}" title="Target this team"><span>${esc(grp)}</span><span>${list.length}</span></div>`;
    for (const a of list) h += `<div class="r-agent ${S.open.includes(a.id) ? 'sel' : ''}" data-id="${a.id}"><div class="av"></div>
      <div style="min-width:0"><div class="nm">${roleMark(a)}${esc(a.name)}</div><div class="act">${esc(label(a))}</div></div><div class="q">${a.queue.length ? 'q' + a.queue.length : ''}</div></div>`;
  }
  if (!g.size) h = `<div class="hint" style="padding:12px">No sessions.</div>`;
  $('#rosterList').innerHTML = h;
  $$('#rosterList .r-agent').forEach(el => applyAvatar(el.querySelector('.av'), S.agents.get(el.dataset.id)));
}
function renderCells() {
  const box = $('#cells'); const seen = new Set();
  for (const id of S.order) {
    const a = S.agents.get(id); if (!a) continue; seen.add(id);
    let el = box.querySelector(`.cell[data-id="${id}"]`);
    if (!el) {
      el = document.createElement('div'); el.className = 'cell'; el.dataset.id = id;
      el.innerHTML = `<div class="frame"><button class="edit" title="Change icon">icon</button><span class="qbadge"></span><canvas width="16" height="14"></canvas></div>
        <div class="meta"><div class="nm"><i class="dot"></i><span></span></div><div class="act"></div><span class="mdl" hidden></span></div>`;
      box.insertBefore(el, box.querySelector('.cell.spawn'));
    }
    const st = uiState(a.status);
    el.className = `cell ${st} ${S.open.includes(id) ? 'open' : ''}`;
    el.querySelector('.dot').className = 'dot ' + st;
    el.querySelector('.nm span').textContent = a.name;
    el.querySelector('.act').textContent = label(a);
    { const ml = modelLabel(a), m = el.querySelector('.mdl'); if (m) { m.textContent = ml || ''; m.hidden = !ml; } }
    el.querySelector('.qbadge').textContent = a.queue.length ? `queue ${a.queue.length}` : '';
    const icon = iconOf(a), key = `${icon}|${a.pfx}|${a.pfy}|${a.pzoom}`;
    if (el._key !== key) {
      el._key = key; const fr = el.querySelector('.frame');
      if (isCritter(icon)) { fr.classList.remove('has-img'); fr.style.backgroundImage = ''; el._critter = makeCritter(critterSeed(icon)); }
      else { el._critter = null; placeImage(fr, icon, a.pfx, a.pfy, a.pzoom); }
    }
    el._state = st;
  }
  $$('.cell[data-id]', box).forEach(el => { if (!seen.has(el.dataset.id)) el.remove(); });
  if (!box.querySelector('.cell.spawn')) {
    const ad = document.createElement('div'); ad.className = 'cell spawn'; ad.innerHTML = `<div class="frame">+ spawn</div>`;
    ad.onclick = openSpawn; box.appendChild(ad);
  }
}
(function animate(t) {
  for (const el of $$('.cell[data-id]')) if (el._critter) drawCritter(el.querySelector('canvas'), el._critter, el._state, t, S.agents.get(el.dataset.id)?.color);
  requestAnimationFrame(animate);
})(0);
function renderTargets() {
  const sel = $('#target'); const v = sel.value;
  let h = `<option value="all">all sessions (broadcast)</option><option value="idle">all idle sessions</option>`;
  const groups = [...new Set([...S.agents.values()].map(a => a.dept))];
  if (groups.length) h += `<optgroup label="teams">${groups.map(d => `<option value="dept:${esc(d)}">team: ${esc(d)}</option>`).join('')}</optgroup>`;
  const projects = [...new Set([...S.agents.values()].map(a => a.project))];
  if (projects.length) h += `<optgroup label="projects">${projects.map(p => `<option value="project:${esc(p)}">project: ${esc(p)}</option>`).join('')}</optgroup>`;
  if (S.order.length) h += `<optgroup label="sessions">${S.order.map(id => S.agents.get(id)).filter(Boolean).map(a => `<option value="${a.id}">${esc(a.name)} (${uiState(a.status)})</option>`).join('')}</optgroup>`;
  sel.innerHTML = h;
  if ([...sel.options].some(o => o.value === v)) sel.value = v;
}

// ------------------------------------------------------------------ terminals
function openTerm(id) {
  if (S.open.includes(id)) { focusTerm(id); return; }
  S.open.push(id);
  while (S.open.length > S.layout) closeTerm(S.open[0]);
  const tile = document.createElement('div'); tile.className = 'tile'; tile.dataset.id = id;
  tile.innerHTML = `<div class="tile-h"><div class="av"></div><span class="nm"></span><span class="mdl"></span><span class="act"></span>
    <button class="icon-btn" data-act="clear" title="Start a fresh context">clear context</button><button class="icon-btn" data-act="int" title="Esc + Ctrl+C">interrupt</button>
    <button class="icon-btn" data-act="restart">restart</button><button class="icon-btn" data-act="close" title="Close terminal view">×</button></div><div class="term"></div>`;
  $('#deck').appendChild(tile);
  $('.deck-empty')?.remove();
  const term = new Terminal({
    fontFamily: "'JetBrains Mono', ui-monospace, Consolas, monospace", fontSize: 12, cursorBlink: true, allowProposedApi: true, scrollback: 5000,
    theme: { background: '#000000', foreground: '#f2f2f2', cursor: '#f2f2f2', cursorAccent: '#000000', selectionBackground: '#444444',
      black: '#000000', red: '#d0d0d0', green: '#bdbdbd', yellow: '#e0e0e0', blue: '#a8a8a8', magenta: '#c4c4c4', cyan: '#b4b4b4', white: '#f2f2f2',
      brightBlack: '#5c5c5c', brightRed: '#ffffff', brightGreen: '#e6e6e6', brightYellow: '#ffffff', brightBlue: '#d0d0d0', brightMagenta: '#e6e6e6', brightCyan: '#dcdcdc', brightWhite: '#ffffff' },
  });
  const fit = new FitAddon.FitAddon(); term.loadAddon(fit);
  term.open(tile.querySelector('.term'));
  term.onData(d => send({ type: 'input', id, d }));
  term.textarea?.addEventListener('focus', () => focusTerm(id));
  const doFit = () => { try { fit.fit(); send({ type: 'resize', id, cols: term.cols, rows: term.rows }); } catch {} };
  const ro = new ResizeObserver(() => requestAnimationFrame(doFit)); ro.observe(tile.querySelector('.term'));
  S.terms.set(id, { term, fit, tile, ro });
  document.fonts.ready.then(doFit);
  send({ type: 'subscribe', id });
  setTimeout(doFit, 30);
  focusTerm(id); renderAll(); $('#target').value = id; // prompts go to the agent whose terminal is shown
}
function closeTerm(id) {
  const t = S.terms.get(id);
  if (t) { t.ro.disconnect(); t.term.dispose(); t.tile.remove(); S.terms.delete(id); send({ type: 'unsubscribe', id }); }
  S.open = S.open.filter(x => x !== id);
  if (S.focus === id) S.focus = null;
  emptyDeck(); renderRoster(); renderCells();
}
function focusTerm(id) { S.focus = id; $$('.tile').forEach(t => t.classList.toggle('focus', t.dataset.id === id)); S.terms.get(id)?.term.focus(); }
function renderDeckHeaders() {
  for (const [id, t] of S.terms) {
    const a = S.agents.get(id); if (!a) continue;
    applyAvatar(t.tile.querySelector('.av'), a);
    t.tile.querySelector('.nm').textContent = a.name;
    { const ml = modelLabel(a), el = t.tile.querySelector('.mdl'); el.textContent = ml || (a.kind === 'shell' || a.kind === 'process' ? '' : 'model unknown'); el.title = ml ? `from ${a.modelSrc}` : 'Shown once the agent replies (claude) or when set with --model / --effort in its command'; el.hidden = !el.textContent; }
    t.tile.querySelector('.act').textContent = `${label(a)}${a.queue.length ? ` · queue ${a.queue.length}` : ''}`;
  }
}
function emptyDeck() {
  if (!S.open.length && !$('.deck-empty')) {
    const d = document.createElement('div'); d.className = 'deck-empty'; d.style.gridColumn = '1 / -1'; d.style.gridRow = '1 / -1';
    d.textContent = S.agents.size ? 'click an agent to see its terminal' : 'spawn an agent to get started';
    $('#deck').appendChild(d);
  }
}
const confirmClear = (a) => askConfirm('clear context', `Clear ${a.name}'s context? ${isAI(a) ? 'It forgets this conversation but keeps its role, folder and task history.' : 'This clears its terminal screen.'}`, 'clear').then(ok => { if (ok) send({ type: 'clearContext', target: a.id }); });
const targetAgent = (id) => { $('#target').value = id; $('#prompt').focus(); };
$('#deck').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]'); if (!b) return;
  const id = b.closest('.tile').dataset.id;
  if (b.dataset.act === 'close') closeTerm(id);
  if (b.dataset.act === 'int') send({ type: 'interrupt', target: id });
  if (b.dataset.act === 'restart') askConfirm('restart session', 'Restart this session? The process will be killed and respawned.', 'restart').then(ok => { if (ok) { closeTerm(id); send({ type: 'restart', id }); } });
  if (b.dataset.act === 'clear') confirmClear(S.agents.get(id));
});
$('#sideSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $$('#sideSeg button').forEach(x => x.classList.toggle('on', x === b)); $$('#drawer [data-pane]').forEach(p => p.hidden = p.dataset.pane !== b.dataset.v); });

// ------------------------------------------------------------------ card interactions
$('#cells').addEventListener('click', (e) => {
  const c = e.target.closest('.cell[data-id]'); if (!c) return;
  if (e.target.closest('.edit')) return openIcon(c.dataset.id);
  if (e.shiftKey) return targetAgent(c.dataset.id);
  openTerm(c.dataset.id);
});
const confirmKill = (a) => askConfirm('kill agent', `Kill ${a.name}? Its process will be terminated and the session removed.`, 'kill').then(ok => { if (ok) send({ type: 'kill', id: a.id }); return ok; });
$('#cells').addEventListener('contextmenu', (e) => {
  const c = e.target.closest('.cell[data-id]'); if (!c) return; e.preventDefault();
  window.Profile?.open(c.dataset.id);
});
$('#cells').addEventListener('dragover', (e) => { const c = e.target.closest('.cell[data-id]'); if (!c) return; e.preventDefault(); $$('.cell.dragover').forEach(x => x !== c && x.classList.remove('dragover')); c.classList.add('dragover'); });
$('#cells').addEventListener('dragleave', (e) => { const c = e.target.closest('.cell[data-id]'); if (c && !c.contains(e.relatedTarget)) c.classList.remove('dragover'); });
$('#cells').addEventListener('drop', (e) => { const c = e.target.closest('.cell[data-id]'); if (!c) return; e.preventDefault(); c.classList.remove('dragover'); const f = imageFrom(e.dataTransfer); if (f) setIconFromFile(c.dataset.id, f); });
$('#rosterList').addEventListener('contextmenu', (e) => { const r = e.target.closest('.r-agent'); if (r) { e.preventDefault(); window.Profile?.open(r.dataset.id); } });
$('#rosterList').addEventListener('click', (e) => {
  const r = e.target.closest('.r-agent'); if (r) return openTerm(r.dataset.id);
  const g = e.target.closest('.group-h'); if (g) { $('#target').value = 'dept:' + g.dataset.group; $('#prompt').focus(); }
});

// ------------------------------------------------------------------ prompt
$('#modeSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; S.mode = b.dataset.m; $$('#modeSeg button').forEach(x => x.classList.toggle('on', x === b)); });
function sendPrompt() { const text = $('#prompt').value.trim(); if (!text) return; send({ type: 'dispatch', target: $('#target').value, text, mode: S.mode === 'queue' ? 'queue' : 'now' }); $('#prompt').value = ''; }
$('#sendBtn').onclick = sendPrompt;
$('#prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); sendPrompt(); } });
$('#interruptBtn').onclick = () => send({ type: 'interrupt', target: $('#target').value });

// ------------------------------------------------------------------ pipeline
function agentOptions(sel) { return `<option value="">session…</option>` + S.order.map(id => S.agents.get(id)).filter(Boolean).map(a => `<option value="${a.id}" ${a.id === sel ? 'selected' : ''}>${esc(a.name)}</option>`).join(''); }
function renderSteps() {
  const box = $('#steps'); if (box.contains(document.activeElement)) return;
  box.innerHTML = S.steps.map((s, i) => `<div class="step" data-i="${i}"><div class="n">${i + 1}</div>
    <div><select data-f="agentId">${agentOptions(s.agentId)}</select><textarea data-f="text" placeholder="${i ? 'Use {{prev}} for the previous output' : 'Prompt for step 1'}">${esc(s.text)}</textarea></div>
    <button class="icon-btn" data-del="${i}" title="Remove step">×</button></div>`).join('');
}
const stepEdit = (e) => { const st = e.target.closest('.step'); if (st && e.target.dataset.f) S.steps[+st.dataset.i][e.target.dataset.f] = e.target.value; };
$('#steps').addEventListener('input', stepEdit); $('#steps').addEventListener('change', stepEdit);
$('#steps').addEventListener('click', (e) => { const d = e.target.closest('[data-del]'); if (!d) return; S.steps.splice(+d.dataset.del, 1); if (!S.steps.length) S.steps.push({ agentId: '', text: '' }); renderSteps(); });
$('#addStep').onclick = () => { if (S.steps.length < 10) { S.steps.push({ agentId: '', text: '{{prev}}' }); renderSteps(); } };
$('#runPipe').onclick = () => {
  const steps = S.steps.filter(s => s.agentId && s.text.trim());
  if (!steps.length) return showNotice('pipeline not started', 'Each step needs a session and a prompt.');
  send({ type: 'pipeline', spec: { name: $('#pipeName').value || 'pipeline-' + Math.random().toString(36).slice(2, 5), steps } });
};
function renderPipes() {
  $('#pipes').innerHTML = [...S.pipelines.values()].slice(-4).reverse().map(p => {
    const state = p.running ? 'running' : (p.index >= p.total ? 'complete' : 'aborted');
    const pips = Array.from({ length: p.total }, (_, i) => `<i class="${i < p.index || p.index >= p.total ? 'd' : i === p.index && p.running ? 'c' : ''}"></i>`).join('');
    const who = p.running ? (S.agents.get(p.steps[p.index]?.agentId)?.name || '?') : '';
    return `<div class="pipe"><div>${esc(p.name)} <span class="st">${p.running ? `step ${p.index + 1}/${p.total} · ${esc(who)}` : state}</span><div class="pips">${pips}</div></div>
      ${p.running ? `<button class="btn" data-cancel="${p.id}">cancel</button>` : ''}</div>`;
  }).join('');
}
$('#pipes').addEventListener('click', (e) => { const b = e.target.closest('[data-cancel]'); if (b) send({ type: 'haltPipeline', pid: b.dataset.cancel }); });

// ------------------------------------------------------------------ logs
function addLog(e) {
  const d = new Date(e.t);
  const div = document.createElement('div'); div.className = 'le ' + e.level;
  div.innerHTML = `<time>${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}</time><span>${esc(e.text)}</span>`;
  if (e.agentId) { div.style.cursor = 'pointer'; div.onclick = () => S.agents.has(e.agentId) && window.Profile?.open(e.agentId); }
  const box = $('#log'); const stick = box.scrollTop + box.clientHeight >= box.scrollHeight - 10;
  box.appendChild(div); while (box.children.length > 300) box.firstChild.remove();
  if (stick) box.scrollTop = box.scrollHeight;
}
$('#clearLog').onclick = () => $('#log').innerHTML = '';

// ------------------------------------------------------------------ spawn
const NAMES = ['pip', 'nib', 'byte', 'moss', 'dot', 'echo', 'tock', 'fern', 'bolt', 'quill', 'rune', 'wisp', 'gizmo', 'pebble'];
const SP = { icon: '', color: '#f2f2f2' };
function drawSpawnIcon() {
  const el = $('#fIconPrev');
  if (isCritter(SP.icon)) { el.className = 'av big critter'; el.style.backgroundImage = `url(${critterUrl(critterSeed(SP.icon), 'idle', SP.color)})`; el.style.backgroundSize = ''; el.style.backgroundPosition = ''; }
  else { el.className = 'av big'; placeImage(el, SP.icon); }
}
// Agent CLIs that aren't on this PC stay visible but say so; a plain shell always works.
const toolOf = (cmd) => cmd.trim().split(/\s/)[0].replace(/\.(exe|cmd)$/i, '').toLowerCase();
const missingTool = (cmd) => { const t = toolOf(cmd); return S.tools[t] === false ? t : null; };
const INSTALL = { claude: 'irm https://claude.ai/install.ps1 | iex', codex: 'npm install -g @openai/codex', gemini: 'npm install -g @google/gemini-cli', copilot: 'npm install -g @github/copilot' };
const toolHelp = (t) => `${t} is not installed on this PC. Agents using a plain shell or another installed tool still work. To install it, run this in PowerShell and restart the console: ${INSTALL[t]}`;
function fillForms() {
  $$('#presets button').forEach(b => { const t = missingTool(b.dataset.c); b.classList.toggle('missing', !!t); b.title = t ? `${t} is not installed on this PC` : ''; });
  $('#groupList').innerHTML = S.groups.map(d => `<option value="${esc(d)}">`).join('');
  if (!$('#fCwd').value) $('#fCwd').value = S.defaults.cwd || '';
}
function openSpawn() {
  const used = new Set([...S.agents.values()].map(a => a.name));
  $('#fName').value = NAMES.find(n => !used.has(n)) || '';
  $('#fGroup').value = S.groups[0] || 'general';
  SP.icon = 'critter:' + Math.random().toString(36).slice(2, 8); SP.color = PALETTE[1 + Math.floor(Math.random() * (PALETTE.length - 1))];
  syncPalette($('#fPalette'), SP.color); drawSpawnIcon(); $('#fProject').value = ''; $('#fRole').value = 'worker';
  $('#spawnModal').classList.add('show'); $('#fName').focus();
}
$('#spawnBtn').onclick = openSpawn;
renderPalette($('#fPalette'), () => SP.color, (c) => { SP.color = c; drawSpawnIcon(); });
$('#fIconReroll').onclick = () => { SP.icon = 'critter:' + Math.random().toString(36).slice(2, 8); drawSpawnIcon(); };
$('#fIcon').addEventListener('change', async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) { SP.icon = await uploadImage(f); drawSpawnIcon(); } });
$('#cancelSpawn').onclick = () => $('#spawnModal').classList.remove('show');
$$('.modal').forEach(m => m.addEventListener('click', (e) => { if (e.target === m) m.classList.remove('show'); }));
$('#presets').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; $$('#presets button').forEach(x => x.classList.toggle('on', x === b)); $('#fCmd').value = b.dataset.c; });
$('#confirmSpawn').onclick = () => {
  { const t = missingTool($('#fCmd').value); if (t) return showNotice(`${t} not installed`, toolHelp(t)); }
  send({ type: 'spawn', opts: { name: $('#fName').value, dept: $('#fGroup').value.trim() || 'general', cmd: $('#fCmd').value.trim(), cwd: $('#fCwd').value.trim(), quietMs: +$('#fQuiet').value, portrait: SP.icon, color: SP.color, project: $('#fProject').value.trim(), role: $('#fRole').value, account: $('#fAccount').value } });
  $('#spawnModal').classList.remove('show');
  const before = new Set(S.order);
  const iv = setInterval(() => { const n = S.order.find(id => !before.has(id)); if (n) { clearInterval(iv); openTerm(n); } }, 100);
  setTimeout(() => clearInterval(iv), 4000);
};
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') $$('.modal').forEach(m => m.classList.remove('show'));
  if (e.key === 'Enter' && $('#spawnModal').classList.contains('show') && e.target.tagName === 'INPUT') $('#confirmSpawn').click();
});

setInterval(() => { const d = new Date(); $('#clock').textContent = `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }, 1000);
emptyDeck(); renderSteps(); connect();
