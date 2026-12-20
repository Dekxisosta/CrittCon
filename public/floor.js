// floor view — the secretary's room, then one row per team: its lounge, with the workspaces (projects) it works in beside it.
// Running critters go to their desk in their workspace; idle ones rest in their team's lounge.
// The secretary has one room of her own: a couch, a computer beside it, and a button she presses when one of her hooks runs.
// Drag a critter onto a workspace to reassign it, or onto another lounge to change its team.
'use strict';
(() => {
  let K = 3;                   // screen px per logical px (shrinks a little when a row doesn't fit)
  const DESK = 24, SLOT = 20, LOFT = 21;   // width of a desk, of a resting place, and height of a lounge's upper level
  const H = 64, FLOOR = 56, CEIL = 4, WALL = 2, GAP = 6, PIPE = 18;
  const view = $('#floorView'), cv = $('#floorCanvas'), ctx = cv.getContext('2d'), tip = $('#floorTip');
  const ents = new Map();      // id -> { x, y, tx, ty, phase }
  const imgs = new Map();      // file -> HTMLImageElement
  const sprite = document.createElement('canvas'); sprite.width = 16; sprite.height = 14;
  let rooms = [], info = new Map(), lastProjKey = '', hover = null, drag = null, W = 300, TH = H;

  // ---------------------------------------------------------------- project info (MCP, deps)
  async function refreshInfo() {
    try { const list = await fetch('/api/projects').then(r => r.json()); info = new Map(list.map(p => [p.key, p])); } catch {}
  }
  setInterval(refreshInfo, 10000);

  // ---------------------------------------------------------------- layout
  const everyone = () => S.order.map(id => S.agents.get(id)).filter(Boolean);
  const roomKey = (a) => a.roomKey || 'label:' + a.project;
  const isSec = (a) => a.role === 'secretary';
  const perLevel = (members) => Math.max(3, Math.ceil(members.length / 2));   // places per level; more than 3 agents use two levels
  const deskAt = (r, i) => ({ x: r.x + 20 + (i % r.per) * DESK, up: i >= r.per ? LOFT : 0 });
  function layout() {
    const secs = everyone().filter(isSec), all = everyone().filter(a => !isSec(a));
    const offices = secs.map(a => ({ kind: 'office', key: 'office:' + a.id, name: a.dept, project: roomKey(a), members: [a], w: 112 }));
    const lounges = [...new Set(all.map(a => a.dept))].sort().map(team => {
      const members = all.filter(a => a.dept === team);
      const per = perLevel(members);
      return { kind: 'lounge', key: 'team:' + team, name: team, members, per, w: per * SLOT + 8 };
    });
    const spaces = new Map(S.workspaces.map(w => [w.key, { key: w.key, name: w.name, path: w.path }]));
    for (const a of all) if (!spaces.has(roomKey(a))) spaces.set(roomKey(a), { key: roomKey(a), name: a.project, path: a.projectRoot || null });
    for (const a of secs) if (!all.some(b => roomKey(b) === roomKey(a))) spaces.delete(roomKey(a));   // her own folder isn't a second room
    const works = [...spaces.values()].sort((a, b) => a.name.localeCompare(b.name)).map(p => {
      const members = all.filter(a => roomKey(a) === p.key), nm = info.get(p.key)?.mcp?.length || 0;
      const per = perLevel(members);
      return { ...p, kind: 'project', members, per, w: Math.max(92, DESK * Math.min(per, members.length) + 18 + Math.min(nm, 6) * 8), mcpN: nm, depN: (info.get(p.key)?.deps || []).reduce((s, d) => s + d.items.length, 0) };
    });
    // A workspace sits beside the lounge of the team with the most agents in it; unused ones go to the last row.
    const ownerOf = (r) => { const n = {}; for (const a of r.members) n[a.dept] = (n[a.dept] || 0) + 1; return Object.keys(n).sort((a, b) => n[b] - n[a] || a.localeCompare(b))[0]; };
    const col = Math.max(0, ...lounges.map(r => r.w)), left = col ? col + PIPE : 0;   // the pipes run between the two columns
    for (const r of lounges) r.w = col;                                  // same width, so the columns line up
    const widest = Math.max(92, ...works.map(r => r.w)), need = Math.max(left + widest, ...offices.map(r => r.w)) + 4;
    K = Math.floor(Math.max(2, Math.min(3, view.clientWidth / need)) * H) / H;   // whole pixels per row of rooms
    W = Math.max(Math.floor(view.clientWidth / K), need);
    let y = 0;
    const rows = [];                                                     // [rooms, start x]
    const pack = (list, start) => { let row = [], x = start; for (const r of list) { if (row.length && x + r.w > W - 4) { rows.push(row); row = []; x = start; } r.x = x; row.push(r); x += r.w + GAP; } rows.push(row); };
    for (const r of offices) { r.x = 0; rows.push([r]); }
    for (const l of lounges) { const from = rows.length; pack(works.filter(r => ownerOf(r) === l.name), left); l.x = 0; rows[from].unshift(l); }
    const spare = works.filter(r => !r.members.length); if (spare.length) pack(spare, left);
    const full = Math.max(...rows.flat().map(r => r.x + r.w), 0), x0 = Math.max(2, Math.floor((W - full) / 2));
    for (const row of rows) { for (const r of row) { r.x = r.kind === 'office' ? Math.floor((W - r.w) / 2) : r.x + x0; r.y = y; } y += H; }
    TH = Math.max(H, y); rooms = [...offices, ...lounges, ...works];
    const key = works.map(r => r.key).join('|');
    if (key !== lastProjKey) { lastProjKey = key; refreshInfo(); }
  }
  const shortName = (a) => a.name.startsWith(a.dept + '-') ? a.name.slice(a.dept.length + 1) : a.name;   // the room already says the team
  const loungeOf = (a) => rooms.find(r => r.key === 'team:' + a.dept);
  const officeOf = (a) => rooms.find(r => r.key === 'office:' + a.id);

  // ---------------------------------------------------------------- the secretary's room
  const COUCH = { x: 10, w: 40 }, BUTTON = 92, SEAT = 5;   // offsets inside the room; SEAT = how high she sits
  const presses = [];          // hook runs she still has to press the button for: { agent, ok, t, at }
  const pressOf = (a) => presses.find(p => p.agent === a.name);
  function stepSecretary(a, e, dt, t) {
    const r = officeOf(a), p = pressOf(a), seatR = r.x + COUCH.x + COUCH.w;
    e.tx = p ? r.x + BUTTON - 9 : uiState(a.status) === 'idle' ? idleX(a, e, t, r.x + COUCH.x + 14, r.x + 12, r.x + BUTTON - 10, r.key) : seatR - 7;   // works from the couch end next to the computer
    if (p || uiState(a.status) !== 'idle') e.act = null;
    const dx = e.tx - e.x, s = Math.min(Math.abs(dx), dt * (p ? 0.06 : 0.035)); e.x += Math.sign(dx) * s;
    e.x = Math.max(r.x + 10, Math.min(r.x + r.w - 10, e.x));
    e.y = e.ty = r.y - (e.x <= seatR - 2 ? SEAT : 0);
    if (p && Math.abs(e.tx - e.x) < 0.6) { p.at ??= t; if (t - p.at > 1900) presses.splice(presses.indexOf(p), 1); }
  }
  const pushing = (p, t) => p?.at !== undefined && t - p.at > 250 && t - p.at < 1100;
  function drawOffice(r, t) {
    const a = r.members[0], p = pressOf(a), cx = r.x + COUCH.x, cw = COUCH.w;
    // couch: back, seat, arms, legs
    R(cx, FLOOR - 14, cw, 8, '#424242'); R(cx + cw / 2, FLOOR - 13, 1, 7, '#363636');
    R(cx, FLOOR - 6, cw, 4, '#5c5c5c'); R(cx - 3, FLOOR - 9, 3, 7, '#505050'); R(cx + cw, FLOOR - 9, 3, 7, '#505050');
    R(cx - 1, FLOOR - 2, 1, 2, '#333'); R(cx + cw, FLOOR - 2, 1, 2, '#333');
    drawDesk(a, r.x + 56, t, 0);
    // button on a stand: goes down and rings when she presses it, grey if the hook failed
    const bx = r.x + BUTTON, down = pushing(p, t), done = p?.at !== undefined && t - p.at > 250;
    R(bx, FLOOR - 8, 8, 8, '#3c3c3c'); R(bx + 1, FLOOR - 6, 6, 1, '#2a2a2a'); R(bx - 1, FLOOR - 9, 10, 1, '#5a5a5a');
    R(bx + 1, FLOOR - (down ? 10 : 12), 6, down ? 1 : 3, done ? (p.ok ? '#ff6b5e' : '#8a8a8a') : '#a33d35');
    if (done && p.ok) for (let k = 0; k < 2; k++) {
      const n = (t - p.at - 250) / 130 - k * 4; if (n < 0 || n > 9) continue;
      ctx.globalAlpha = 1 - n / 10; R(bx - 1 - n / 2, FLOOR - 14 - n, 10 + n, 1, '#ff6b5e'); ctx.globalAlpha = 1;
    }
  }
  // ---------------------------------------------------------------- what resting agents do
  const ACTS = matchMedia('(prefers-reduced-motion: reduce)').matches ? ['book', 'game', 'sleep', 'rest'] : ['walk', 'walk', 'walk', 'book', 'book', 'game', 'game', 'sleep', 'rest'];
  const rand = (a, b) => a + Math.random() * (b - a);
  // Where a resting agent goes: home (its own place), or somewhere on the same level while strolling. lo/hi: that level's ends.
  function idleX(a, e, t, home, lo, hi, level) {
    if (a.asleep) { e.act = { kind: 'sleep', until: Infinity }; return home; }   // not started yet: asleep until its first task
    if (!e.act || t > e.act.until) {
      const crowded = [...ents.values()].some(o => o !== e && o.act?.kind === 'walk' && o.act.level === level);   // one stroller per level keeps names readable
      let kind; do kind = ACTS[Math.floor(Math.random() * ACTS.length)]; while (kind === 'walk' && crowded || kind !== 'walk' && kind === e.act?.kind);
      e.act = { kind, level, until: kind === 'walk' ? Infinity : t + rand(15000, 40000), x: home, stops: 2 + Math.floor(Math.random() * 3), wait: 0 };
    }
    const w = e.act; if (w.kind !== 'walk') return home;
    if (w.x < lo || w.x > hi) w.x = home;                                 // the room moved (window resized)
    if (Math.abs(w.x - e.x) < 0.6 && t > w.wait) {
      if (w.stops-- > 0) { do w.x = rand(lo, hi); while (Math.abs(w.x - e.x) < (hi - lo) / 4); w.wait = t + rand(1500, 4000); }
      else { e.act = null; return home; }
    }
    return w.x;
  }
  // What it holds: an open book, a handheld console, or nothing but a few z's.
  function drawIdleProp(e, x, y, t) {
    const k = e.act?.kind, c = t + e.phase;
    if (k === 'book') {
      R(x + 5.5, y + 9, 5, 3, ['#b5533f', '#3f7fb5', '#5d9a4e', '#a8843a'][Math.floor(e.phase) % 4]);
      R(x + 6, y + 9, 2, 2.4, '#f2efe4'); R(x + 8, y + 9, 2, 2.4, '#d6d1c0');
      const f = (c % 4200) / 350; if (f < 1) R(x + 9.6 - f * 3.2, y + 8.6, 0.5, 2.6, '#fff');         // turning a page
    } else if (k === 'game') {
      R(x + 5.5, y + 9, 5, 2.6, '#d9d9e2'); R(x + 6.7, y + 9.4, 2.6, 1.8, '#16202c');
      R(x + 6.9 + Math.floor(c / 300) % 3 * 0.7, y + 9.7 + Math.floor(c / 450) % 2 * 0.7, 0.7, 0.7, '#7dff9a');
      R(x + 9.6, y + 9.9, 0.6, 0.6, Math.floor(c / 170) % 5 === 3 ? '#fff' : '#d4483b');
    } else if (k === 'sleep') for (let i = 0; i < 2; i++) {
      const n = (c / 2600 + i / 2) % 1, zx = x + 13 + n * 3, zy = y + 4 - n * 7;
      ctx.globalAlpha = Math.min(1, (1 - n) * 1.6); R(zx, zy, 3, 0.8, '#cfcfcf'); R(zx + 1, zy + 1, 1, 0.9, '#cfcfcf'); R(zx, zy + 2, 3, 0.8, '#cfcfcf'); ctx.globalAlpha = 1;
    }
  }
  // Where does each agent want to be?
  function targetFor(a, e, t) {
    if (uiState(a.status) === 'idle') {                                   // own resting place in the lounge
      const L = loungeOf(a), i = L.members.findIndex(m => m.id === a.id);
      const home = L.x + L.w / 2 + (i % L.per - (Math.min(L.per, L.members.length - (i >= L.per ? L.per : 0)) - 1) / 2) * SLOT;
      return { x: e ? idleX(a, e, t, home, L.x + 10, L.x + L.w - 10, L.key + (i >= L.per)) : home, y: L.y - (i >= L.per ? LOFT : 0) };
    }
    const room = rooms.find(r => r.key === roomKey(a));
    const d = deskAt(room, room.members.findIndex(m => m.id === a.id));
    return { x: d.x - 6, y: room.y - d.up };   // beside own desk
  }

  // ---------------------------------------------------------------- drawing helpers (logical px)
  const R = (x, y, w, h, c) => { const s = K * (window.devicePixelRatio || 1), p = (v) => Math.round(v * s) / s; ctx.fillStyle = c; ctx.fillRect(p(x), p(y), Math.max(p(x + w) - p(x), 1 / s), Math.max(p(y + h) - p(y), 1 / s)); };
  function drawRoom(r, t) { ctx.save(); ctx.translate(0, r.y); paintRoom(r, t); ctx.restore(); }
  function paintRoom(r, t) {
    const lit = r.kind !== 'lounge' && r.members.some(m => uiState(m.status) === 'running');
    const wallC = lit || drag?.room?.key === r.key ? '#f2f2f2' : '#3a3a3a';
    R(r.x, CEIL, r.w, FLOOR - CEIL, r.kind === 'lounge' ? '#0b0b0b' : '#070707');     // interior
    // back-wall panel seams
    for (let x = r.x + 12; x < r.x + r.w - 4; x += 16) R(x, CEIL + 10, 1, FLOOR - CEIL - 12, '#121212');
    // header plate
    R(r.x, CEIL, r.w, 9, lit ? '#1c1c1c' : '#111');
    R(r.x, CEIL + 9, r.w, 1, wallC);
    // ceiling light
    const on = lit ? (Math.sin(t / 300) > -0.9 ? '#f2f2f2' : '#888') : (r.kind === 'lounge' ? '#777' : '#2a2a2a');
    R(r.x + r.w / 2 - 6, CEIL + 10, 12, 1, on);
    // floor
    R(r.x, FLOOR, r.w, 2, wallC);
    for (let x = r.x; x < r.x + r.w; x += 6) R(x, FLOOR + 2, 3, 1, '#1e1e1e');
    for (const wx of [r.x, r.x + r.w - WALL]) R(wx, CEIL, WALL, FLOOR - CEIL, wallC);
    R(r.x, CEIL - 1, r.w, 1, wallC);
    if (r.kind === 'lounge') drawLounge(r, t); else if (r.kind === 'office') drawOffice(r, t); else drawProject(r, t);
    if (r.kind === 'project' && hover?.room?.key === r.key && !hover.inside) R(r.x, CEIL, r.w, 9, 'rgba(255,255,255,.08)');
    if (drag?.room?.key === r.key) R(r.x, CEIL, r.w, FLOOR - CEIL, 'rgba(255,255,255,.08)');
  }
  // Pipes from a team's lounge to every project its agents work in. Lit while work is going on.
  function drawPipes() {
    const lounges = rooms.filter(r => r.kind === 'lounge'), links = [];
    lounges.forEach((l, li) => {
      for (const w of rooms) {
        if (w.kind !== 'project') continue;
        const crew = w.members.filter(a => a.dept === l.name); if (!crew.length) continue;
        const x1 = l.x + l.w, y1 = l.y + FLOOR - 7, gx = x1 + 5 + (li % 3) * 4, first = !rooms.some(r => r.kind === 'project' && r.y === w.y && r.x < w.x);
        const yw = w.y + FLOOR - 7, yc = w.y + H - 2, xc = w.x + w.w / 2;
        const pts = first ? (w.y === l.y ? [[x1, y1], [w.x, y1]] : [[x1, y1], [gx, y1], [gx, yw], [w.x, yw]])   // straight across, or down the gap between the columns
          : [[x1, y1], [gx, y1], [gx, yc], [xc, yc], [xc, w.y + FLOOR + 2]];                                     // past other rooms: under them, then up
        links.push({ pts, busy: crew.filter(a => uiState(a.status) === 'running') });
      }
    });
    const line = (pts, r, c) => { for (let i = 1; i < pts.length; i++) { const [ax, ay] = pts[i - 1], [bx, by] = pts[i], h = ay === by; R(Math.min(ax, bx) - (h ? 0 : r), Math.min(ay, by) - (h ? r : 0), Math.abs(bx - ax) + (h ? 0 : r * 2), Math.abs(by - ay) + (h ? r * 2 : 0), c); if (i > 1) R(ax - r, ay - r, r * 2, r * 2, c); } };
    for (const lit of [false, true]) {                                    // lit pipes on top; insides last, so joints stay open
      const group = links.filter(k => !!k.busy.length === lit);
      for (const { pts } of group) line(pts, 2.5, lit ? '#f2f2f2' : '#4a4a4a');
      for (const { pts } of group) line(pts, 1.5, '#141414');
    }
    for (const { pts, busy } of links) {
      const c = busy.length ? '#f2f2f2' : '#4a4a4a';
      const collar = ([x, y], [nx, ny]) => ny === y ? R(nx > x ? x : x - 2, y - 4, 2, 8, c) : R(x - 4, ny > y ? y : y - 2, 8, 2, c);
      collar(pts[0], pts[1]); collar(pts[pts.length - 1], pts[pts.length - 2]);
    }
  }
  function drawLoft(r, ladderX) { R(r.x + WALL, FLOOR - LOFT, r.w - WALL * 2, 1, '#4a4a4a'); for (let k = 0; k < 5; k++) R(ladderX, FLOOR - LOFT + 3 + k * 4, 3, 1, '#333'); }
  function drawLounge(r, t) {
    // a couch per level, and a ladder to the upper one
    const two = r.members.length > r.per;
    for (const f of two ? [FLOOR, FLOOR - LOFT] : [FLOOR]) {
      const cx = r.x + 6, cw = r.w - 12;
      if (f !== FLOOR) drawLoft(r, r.x + r.w - 6);
      R(cx, f - 9, cw, 3, '#3c3c3c'); R(cx, f - 6, cw, 4, '#4c4c4c'); R(cx - 2, f - 8, 2, 6, '#444'); R(cx + cw, f - 8, 2, 6, '#444');
      R(cx + 1, f - 2, 1, 2, '#333'); R(cx + cw - 2, f - 2, 1, 2, '#333');
    }
    if (!two) { R(r.x + r.w / 2 - 2, CEIL + 16, 5, 5, '#333'); R(r.x + r.w / 2, CEIL + 17, 1, 2, '#bbb'); }   // wall clock
  }
  function drawDesk(a, dx, t, i) {
    const st = uiState(a.status);
    // desk
    R(dx, FLOOR - 7, 14, 2, '#5a5a5a'); R(dx + 1, FLOOR - 5, 1, 5, '#444'); R(dx + 12, FLOOR - 5, 1, 5, '#444');
    // monitor
    R(dx + 3, FLOOR - 15, 9, 7, '#2a2a2a'); R(dx + 7, FLOOR - 8, 1, 1, '#2a2a2a');
    const scr = st === 'running' ? (a.color || '#f2f2f2') : st === 'exited' ? '#300' : '#0d0d0d';
    R(dx + 4, FLOOR - 14, 7, 5, scr);
    if (st === 'running') for (let k = 0; k < 3; k++) if ((Math.floor(t / 120) + k + i) % 4) R(dx + 5, FLOOR - 13 + k * 1.5, 1 + ((k * 7 + Math.floor(t / 90)) % 4), 0.6, '#000');
  }
  function drawProject(r, t) {
    if (r.members.length > r.per) drawLoft(r, r.x + 3);
    r.members.forEach((a, i) => { const d = deskAt(r, i); ctx.save(); ctx.translate(0, -d.up); drawDesk(a, d.x, t, i); ctx.restore(); });
    // MCP racks against the right wall, one per server (max 6)
    for (let k = 0; k < Math.min(r.mcpN || 0, 6); k++) {
      const rx = r.x + r.w - 10 - k * 8;
      R(rx, FLOOR - 20, 6, 20, '#1d1d1d'); R(rx, FLOOR - 20, 6, 1, '#3a3a3a');
      for (let j = 0; j < 4; j++) { R(rx + 1, FLOOR - 18 + j * 4, 4, 2, '#2c2c2c'); R(rx + 4, FLOOR - 18 + j * 4, 1, 1, ((Math.floor(t / 200) + j + k) % 3) ? '#8fcf8a' : '#2c2c2c'); }
    }
  }
  function drawAgent(a, e, t) {
    const st = uiState(a.status), moving = Math.hypot(e.tx - e.x, e.ty - e.y) > 0.6 || (drag?.moved && drag.id === a.id);
    const state = st === 'exited' ? 'exited' : (moving || st === 'running') ? 'running' : e.act?.kind === 'sleep' ? 'sleeping' : 'idle';
    const x = Math.round(e.x) - 8, y = Math.round(e.y) + FLOOR - 14;
    if (isCritter(iconOf(a))) {
      drawCritter(sprite, makeCritter(critterSeed(iconOf(a))), state, t + e.phase, a.color);
      ctx.drawImage(sprite, x, y);
    } else {
      // uploaded image: framed head on little legs
      const f = iconOf(a); let im = imgs.get(f);
      if (!im) { im = new Image(); im.src = imageUrl(f); imgs.set(f, im); }
      const bob = state === 'running' ? (Math.sin((t + e.phase) / 110) > 0 ? 1 : 0) : 0;
      R(x + 2, y - 1 - bob, 12, 12, a.color || '#f2f2f2');
      if (im.complete && im.naturalWidth) {
        const s = Math.min(im.naturalWidth, im.naturalHeight), fx = (a.pfx ?? 50) / 100, fy = (a.pfy ?? 40) / 100;
        const z = s * 100 / (a.pzoom || 100), sx = Math.max(0, Math.min(im.naturalWidth - z, im.naturalWidth * fx - z / 2)), sy = Math.max(0, Math.min(im.naturalHeight - z, im.naturalHeight * fy - z / 2));
        ctx.save(); if (st === 'exited') ctx.filter = 'grayscale(1) brightness(.5)';
        ctx.drawImage(im, sx, sy, z, z, x + 3, y - bob, 10, 10); ctx.restore();
      }
      const lift = state === 'running' ? Math.floor((t + e.phase) / 140) % 2 : 0;
      R(x + 5, y + 11 - bob, 1, 3 - lift + bob, a.color || '#f2f2f2'); R(x + 10, y + 11 - bob, 1, 2 + lift + bob, a.color || '#f2f2f2');
    }
    if (state === 'idle' || state === 'sleeping') drawIdleProp(e, x, y, t);
    if (isSec(a) && pushing(pressOf(a), t)) R(x + 12, y + 3, 6, 2, a.color || '#f2f2f2');   // arm on the button
    e.box = { x: x, y: y - 2, w: 16, h: 16 };
  }

  // ---------------------------------------------------------------- simulation
  let lastT = 0;
  function step(t) {
    const dt = Math.min(50, t - lastT); lastT = t;
    if (!document.hidden && view.offsetParent) {
      layout();
      for (const a of everyone()) {
        if (isSec(a)) {
          let e = ents.get(a.id); const r = officeOf(a);
          if (!e) { e = { x: r.x + COUCH.x + 14, y: r.y, tx: 0, ty: 0, phase: Math.random() * 4000 }; ents.set(a.id, e); }
          stepSecretary(a, e, dt, t); continue;
        }
        let e = ents.get(a.id);
        if (e && uiState(a.status) !== 'idle') e.act = null;
        const tgt = targetFor(a, e, t);
        if (!e) { e = { x: tgt.x, y: tgt.y, tx: tgt.x, ty: tgt.y, phase: Math.random() * 4000 }; ents.set(a.id, e); }
        if (drag?.moved && drag.id === a.id) { e.x = e.tx = drag.x; e.y = e.ty = drag.y; continue; }
        e.tx = tgt.x; e.ty = tgt.y;
        const dx = e.tx - e.x, dy = e.ty - e.y, dist = Math.hypot(dx, dy);
        if (dist > 0.01) { const s = Math.min(dist, dt * (Math.abs(dy) > 1 || dist > 120 ? 0.16 : e.act?.kind === 'walk' ? 0.018 : 0.035)); e.x += dx / dist * s; e.y += dy / dist * s; }
      }
      for (const id of ents.keys()) if (!S.agents.has(id)) ents.delete(id);
      draw(t);
    }
    requestAnimationFrame(step);
  }
  function draw(t) {
    const dpr = window.devicePixelRatio || 1;
    const cw = W * K, ch = TH * K;
    if (cv.width !== Math.round(cw * dpr) || cv.height !== Math.round(ch * dpr)) { cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); cv.style.width = cw + 'px'; cv.style.height = ch + 'px'; }
    ctx.setTransform(K * dpr, 0, 0, K * dpr, 0, 0); ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, W, TH);
    for (const r of rooms) drawRoom(r, t);
    drawPipes();
    const list = everyone();
    for (const a of list) drawAgent(a, ents.get(a.id), t);
    // text pass at screen resolution
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.textBaseline = 'middle';
    ctx.font = "500 11px 'JetBrains Mono', monospace";
    for (const r of rooms) {
      const lit = r.kind !== 'lounge' && r.members.some(m => uiState(m.status) === 'running');
      ctx.fillStyle = lit ? '#f2f2f2' : '#8a8a8a';
      const label = r.kind === 'office' ? `${r.name} · secretary` : r.kind === 'lounge' ? `${r.name} · ${r.members.filter(a => uiState(a.status) === 'idle').length}/${r.members.length} idle` : r.name;
      let metaW = 0;
      if (r.kind === 'project') {
        ctx.font = "10px 'JetBrains Mono', monospace"; ctx.fillStyle = '#5a5a5a';
        const meta = r.members.length ? `${r.mcpN} mcp · ${r.depN} deps` : 'empty';
        metaW = ctx.measureText(meta).width + 14;
        ctx.textAlign = 'right'; ctx.fillText(meta, (r.x + r.w - 4) * K, (r.y + CEIL + 4.5) * K); ctx.textAlign = 'left';
        ctx.font = "500 11px 'JetBrains Mono', monospace"; ctx.fillStyle = lit ? '#f2f2f2' : '#8a8a8a';
      }
      if (r.kind === 'office') {
        const p = pressOf(r.members[0]);
        if (p?.at !== undefined && t - p.at > 250) { ctx.save(); ctx.font = "10px 'JetBrains Mono', monospace"; ctx.textAlign = 'center'; ctx.fillStyle = '#f2f2f2'; ctx.fillText(p.ok ? 'sent' : 'failed', (r.x + BUTTON + 4) * K, (r.y + FLOOR - 27) * K); ctx.restore(); }
      }
      ctx.fillText(clip(label, r.w * K - 16 - metaW), (r.x + 4) * K, (r.y + CEIL + 4.5) * K);
      // desks of agents who are resting keep a name tag, so it's clear who works here
      if (r.kind === 'project') { ctx.font = "9px 'JetBrains Mono', monospace"; ctx.fillStyle = '#5a5a5a'; ctx.textAlign = 'center'; r.members.forEach((a, i) => { if (uiState(a.status) === 'idle') ctx.fillText(clip(shortName(a), DESK * K), (deskAt(r, i).x + 7) * K, (r.y + FLOOR - 17.5 - deskAt(r, i).up) * K); }); ctx.textAlign = 'left'; ctx.font = "500 11px 'JetBrains Mono', monospace"; }
    }
    ctx.font = "10px 'JetBrains Mono', monospace"; ctx.textAlign = 'center';
    for (const a of list) {
      const e = ents.get(a.id); const open = S.open.includes(a.id);
      ctx.fillStyle = open ? '#f2f2f2' : hover?.agent === a.id ? '#cfcfcf' : '#6a6a6a';
      ctx.fillText((a.role === 'manager' ? '★ ' : a.role === 'secretary' ? '✎ ' : '') + shortName(a), Math.round(e.x) * K, (Math.round(e.y) + FLOOR - 17) * K);
      if (a.queue.length) { ctx.fillStyle = '#f2f2f2'; ctx.fillText(`q${a.queue.length}`, (Math.round(e.x) + 9) * K, (Math.round(e.y) + FLOOR - 11) * K); }
    }
    ctx.textAlign = 'left';
  }
  function clip(s, px) { const max = Math.max(3, Math.floor(px / 6.7)); return s.length > max ? s.slice(0, max - 1) + '…' : s; }

  // ---------------------------------------------------------------- interaction
  const at = (ev) => { const b = cv.getBoundingClientRect(); return { lx: (ev.clientX - b.left) / K, ly: (ev.clientY - b.top) / K }; };
  const roomAt = (lx, ly) => rooms.find(r => lx >= r.x && lx < r.x + r.w && ly >= r.y && ly < r.y + H);
  function hit(ev) {
    const { lx, ly } = at(ev);
    for (const id of [...S.order].reverse()) { const b = ents.get(id)?.box; if (b && lx >= b.x && lx <= b.x + b.w && ly >= b.y - 6 && ly <= b.y + b.h) return { agent: id }; }
    const room = roomAt(lx, ly);
    return room ? { room, inside: ly > room.y + CEIL + 10 } : null;
  }
  // What would dropping this agent here do?
  function dropAction(a, room) {
    if (!room || room.kind === 'office' || isSec(a)) return null;   // the secretary stays in her room, and nobody else moves in
    if (room.kind === 'lounge') return room.name === a.dept ? null : 'team';
    return room.key === roomKey(a) ? null : 'workspace';
  }
  function showTip(ev, text) {
    tip.style.display = text ? 'block' : 'none'; if (!text) return;
    tip.textContent = text;
    const vb = view.getBoundingClientRect();
    tip.style.left = Math.min(ev.clientX - vb.left + 12, vb.width - tip.offsetWidth - 8) + view.scrollLeft + 'px'; tip.style.top = ev.clientY - vb.top + view.scrollTop + 14 + 'px';
  }
  cv.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0) return;
    const h = hit(ev); if (!h?.agent) return;
    drag = { id: h.agent, sx: ev.clientX, sy: ev.clientY, moved: false, x: 0, y: 0, room: null };
    cv.setPointerCapture(ev.pointerId);
  });
  cv.addEventListener('pointermove', (ev) => {
    if (drag) {
      if (!drag.moved && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) > 5) drag.moved = true;
      if (!drag.moved) return;
      const a = S.agents.get(drag.id); if (!a) { drag = null; return; }
      const { lx, ly } = at(ev); drag.x = lx; drag.y = ly - FLOOR + 7;
      const room = roomAt(lx, ly), act = dropAction(a, room); drag.room = act ? room : null;
      cv.style.cursor = 'grabbing';
      showTip(ev, act === 'workspace' ? `move ${a.name} to ${room.name}` : act === 'team' ? `add ${a.name} to team ${room.name}` : isSec(a) ? `${a.name} stays in this room` : `${a.name}: drop on a workspace or another team`);
      return;
    }
    hover = hit(ev);
    cv.style.cursor = hover?.agent ? 'grab' : hover?.room?.kind === 'project' && !hover.inside ? 'pointer' : 'default';
    const a = hover?.agent && S.agents.get(hover.agent), r = hover?.room;
    showTip(ev, a ? `${a.name} · ${label(a)} · ${a.project}` : r && !hover.inside ? (r.kind === 'project' ? `${r.path || r.name} · click for details` : S.teamMeta[r.name]?.specialty || '') : '');
  });
  cv.addEventListener('pointerup', (ev) => {
    const d = drag; drag = null; tip.style.display = 'none'; cv.style.cursor = 'default';
    if (d) {
      const a = S.agents.get(d.id); if (!a) return;
      if (!d.moved) { if (ev.shiftKey) targetAgent(d.id); else openTerm(d.id); return; }
      if (!d.room) return;
      if (d.room.kind === 'lounge') return send({ type: 'update', id: a.id, patch: { dept: d.room.name } });
      if (!d.room.path) return showNotice('agent not moved', `"${d.room.name}" is only a label, so it has no folder to move to. Add the folder as a workspace first.`);
      askConfirm('move agent', `Move ${a.name} to ${d.room.name}? It restarts there with a fresh context: any running task stops and its queue is cleared.${isAI(a) && a.role !== 'secretary' ? ' In a git project it gets its own worktree, so its branch stays separate.' : ''}`, 'move')
        .then(ok => { if (ok) send({ type: 'assignWorkspace', id: a.id, workspace: d.room.path }); });
      return;
    }
    const h = hit(ev); if (ev.button === 0 && h?.room?.kind === 'project' && !h.inside) openProject(h.room.key);
  });
  cv.addEventListener('pointercancel', () => { drag = null; tip.style.display = 'none'; });
  cv.addEventListener('pointerleave', () => { if (!drag) { hover = null; tip.style.display = 'none'; } });
  cv.addEventListener('contextmenu', (ev) => { const h = hit(ev); if (!h?.agent) return; ev.preventDefault(); tip.style.display = 'none'; window.Profile?.open(h.agent); });
  cv.addEventListener('dragover', (ev) => { if (hit(ev)?.agent) ev.preventDefault(); });
  cv.addEventListener('drop', (ev) => { const h = hit(ev); if (!h?.agent) return; ev.preventDefault(); const f = imageFrom(ev.dataTransfer); if (f) setIconFromFile(h.agent, f); });
  document.addEventListener('paste', (ev) => { if (!hover?.agent || $$('.modal.show').length) return; const f = imageFrom(ev.clipboardData); if (f) { ev.preventDefault(); setIconFromFile(hover.agent, f); } }, true);

  async function addWorkspace(value, error) {
    const path = await askText('add workspace', 'A workspace is a project folder you can drag agents onto.', 'add', { value, placeholder: 'full path to the project folder', error });
    if (path !== null) send({ type: 'workspaceAdd', path });
  }
  $('#addWorkspace').onclick = () => addWorkspace();

  // ---------------------------------------------------------------- project panel
  let pjCurrent = null;
  async function openProject(key) {
    await refreshInfo();
    const p = info.get(key); if (!p) return; pjCurrent = p;
    $('#pjRemove').hidden = !p.saved || p.agents.length > 0; $('#pjTarget').hidden = !p.agents.length;
    $('#pjName').textContent = p.name;
    const members = p.agents.map(id => S.agents.get(id)?.name).filter(Boolean);
    $('#pjMeta').innerHTML = `<span>folder <b>${esc(p.root)}</b></span>${p.branch ? `<span>branch <b>${esc(p.branch)}</b></span>` : ''}<span>agents <b>${esc(members.join(', '))}</b></span>${p.files.length ? `<span>has <b>${esc(p.files.join(', '))}</b></span>` : ''}`;
    $('#pjMcp').innerHTML = p.mcp.length ? ['project', 'local', 'user'].map(sc => {
      const rows = p.mcp.filter(m => m.scope === sc); if (!rows.length) return '';
      return `<div class="pj-sec">${sc}${sc === 'project' ? ' · .mcp.json' : ' · ~/.claude.json'}</div>` + rows.map(m => `<div class="pj-row"><span>${esc(m.name)}</span><span class="d">${esc(m.type)}${m.detail ? ' · ' + esc(m.detail) : ''}</span></div>`).join('');
    }).join('') : `<div class="pj-empty">no MCP servers configured</div>`;
    $('#pjDeps').innerHTML = p.deps.length ? p.deps.map(d => `<div class="pj-sec">${esc(d.file)} · ${d.items.length}</div>` + d.items.map(i => `<div class="pj-row"><span>${esc(i.n)}${i.dev ? ' <span class="d">dev</span>' : ''}</span><span class="d">${esc(i.v)}</span></div>`).join('')).join('') : `<div class="pj-empty">no dependency manifest found</div>`;
    const ch = p.claudeHooks || [];
    $('#pjHooks').innerHTML = ch.length ? ['project', 'local', 'user'].map(sc => {
      const rows = ch.filter(x => x.scope === sc); if (!rows.length) return '';
      return `<div class="pj-sec">${sc} · ${sc === 'user' ? '~/.claude/settings.json' : sc === 'local' ? '.claude/settings.local.json' : '.claude/settings.json'}</div>` +
        rows.map(x => `<div class="pj-row"><span>${esc(x.event)} <span class="d">${esc(x.matcher)}</span></span><span class="d">${esc(x.command)}</span></div>`).join('');
    }).join('') : '<div class="pj-empty">no Claude Code hooks configured</div>';
    $('#projModal').classList.add('show');
  }
  $('#pjClose').onclick = () => $('#projModal').classList.remove('show');
  $('#pjRemove').onclick = () => { $('#projModal').classList.remove('show'); send({ type: 'workspaceRemove', path: pjCurrent.root }); };
  $('#pjTarget').onclick = () => { $('#projModal').classList.remove('show'); renderTargets(); $('#target').value = 'project:' + pjCurrent.name; $('#prompt').focus(); };

  // ---------------------------------------------------------------- view toggle
  $('#viewSeg').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    $$('#viewSeg button').forEach(x => x.classList.toggle('on', x === b));
    const floor = b.dataset.v === 'floor';
    $('#floorView').hidden = !floor; $('#cells').hidden = floor;
    $('#floorHint').textContent = floor ? 'click: terminal · right-click: stats · drag: move to a workspace or team' : 'click: terminal · right-click: stats · drop/paste image: set icon';
  });

  window.Floor = { sync() {}, openProject, rooms: () => rooms, ents, onMessage(m) {
    if (m.type === 'hookrun' && presses.length < 3 && everyone().some(a => isSec(a) && a.name === m.run.agent)) presses.push({ agent: m.run.agent, ok: m.run.ok });
    if (m.type === 'workspaceResult' && m.error) addWorkspace(m.path, m.error);
  } };
  refreshInfo();
  requestAnimationFrame(step);
})();
