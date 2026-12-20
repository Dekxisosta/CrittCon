// teams + reports panels
'use strict';
(() => {
  const T = { runs: [], reports: [], view: 'reports', modes: {} };
  const agentsList = () => S.order.map(id => S.agents.get(id)).filter(Boolean);
  const teamsList = () => { const m = new Map(); for (const a of agentsList()) { if (a.role === 'secretary') continue; if (!m.has(a.dept)) m.set(a.dept, []); m.get(a.dept).push(a); } return m; };
  const ago = (t) => { const s = Math.round((Date.now() - t) / 1000); return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.round(s / 60)}m ago` : `${Math.round(s / 3600)}h ago`; };
  const st = (a) => a.alive === false ? 'exited' : uiState(a.status);

  // ------------------------------------------------------------ teams panel
  function renderTeams() {
    if (!$('#teamsModal').classList.contains('show')) return;
    const all = agentsList();
    const sec = all.find(a => a.role === 'secretary');
    const focused = $('#tmList').contains(document.activeElement) ? document.activeElement.id : null;
    const drafts = Object.fromEntries($$('#tmList textarea').map(t => [t.dataset.team, t.value]));
    $('#tmSecretary').innerHTML = `<option value="">none</option>` + all.map(a => `<option value="${a.id}" ${sec?.id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('');
    $('#tmSecNew').hidden = !!sec; $('#tmBrief').hidden = !sec;
    const teams = teamsList();
    $('#tmList').innerHTML = teams.size ? [...teams].map(([team, list]) => {
      const mgr = list.find(a => a.role === 'manager');
      const workers = list.filter(a => a.role !== 'manager');
      const running = T.runs.filter(r => r.team === team && r.status === 'running');
      const mode = T.modes[team] || 'broadcast';
      return `<div class="tm-card" data-team="${esc(team)}">
        <div class="tm-head"><b>${esc(team)}</b><span class="lab">${workers.length} member${workers.length === 1 ? '' : 's'}${running.length ? ` · ${running.length} run${running.length > 1 ? 's' : ''} active` : ''}</span>
          <label class="tm-mgr">manager <select data-act="manager"><option value="">none</option>${list.map(a => `<option value="${a.id}" ${mgr?.id === a.id ? 'selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label></div>
        <div class="tm-members">${list.map(a => `<span class="tm-chip ${st(a)}" title="${esc(a.cmd || 'shell')} · ${esc(a.cwd)}"><i class="dot ${st(a)}"></i>${a.role === 'manager' ? '★ ' : ''}${esc(a.name)}</span>`).join('')}</div>
        <div class="tm-spec"><label>specialty<input data-act="specialty" maxlength="120" placeholder="what this team is best at" value="${esc(S.teamMeta[team]?.specialty || '')}"></label><span class="lab">works on ${[...new Set(list.map(a => a.project))].map(esc).join(', ')}</span></div>
        ${S.teamMeta[team]?.crew ? specBox(team) : ''}
        <textarea data-team="${esc(team)}" id="goal-${esc(team)}" placeholder="${S.teamMeta[team]?.spec?.length ? 'Goal (leave empty to build what the spec describes)…' : mgr ? `Goal for ${esc(mgr.name)} to break down and delegate…` : 'Goal for the team (no manager)…'}">${esc(drafts[team] || '')}</textarea>
        <div class="row end">
          ${mgr ? `<span class="hint" style="margin:0;flex:1">${esc(mgr.name)} gets a brief and delegates to ${workers.map(w => esc(w.name)).join(', ') || 'nobody yet'}</span>`
               : `<div class="seg" data-act="mode"><button data-m="broadcast" class="${mode === 'broadcast' ? 'on' : ''}">broadcast to all</button><button data-m="first-idle" class="${mode === 'first-idle' ? 'on' : ''}">first idle member</button></div><span style="flex:1"></span>`}
          <button class="btn" data-act="clear" title="Fresh context for every idle member">clear context</button><button class="btn solid" data-act="goal">assign goal</button>
        </div>
        ${running.map(r => runLine(r)).join('')}
      </div>`;
    }).join('') : `<div class="hk-empty">Spawn some agents first. Agents in the same team (group) form a team.</div>`;
    if (focused) { const el = document.getElementById(focused); if (el) { el.focus(); el.setSelectionRange?.(el.value.length, el.value.length); } }
  }
  const specBox = (team) => { const f = S.teamMeta[team].spec || []; return `<label class="tm-drop"><input type="file" multiple data-act="spec" accept=".md,.txt,.pdf,.png,.jpg,.jpeg,.webp,.csv,.json,.yml,.yaml,.html"><span>${f.length ? `spec: <b>${f.map(esc).join(', ')}</b> · drop more here` : 'drop the spec here, or click to choose (PDF, Markdown, text, images)'}</span></label>`; };
  async function addSpecs(team, files) {
    const bad = [];
    for (const f of files) {
      try { const r = await fetch(`/api/spec?team=${encodeURIComponent(team)}&name=${encodeURIComponent(f.name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: f }); if (!r.ok) bad.push((await r.json().catch(() => ({}))).error || `${f.name} could not be added.`); }
      catch { bad.push(`${f.name} could not be added. Is the console running?`); }
    }
    if (bad.length) showNotice('spec not added', bad.join(' '));
  }
  // Questions the secretary (or a team without one) passed to you.
  function renderQuestions() {
    const open = S.questions.filter(q => q.status === 'open' && !q.toId);
    $('#teamsBtn').textContent = open.length ? `teams (${open.length} for you)` : 'teams';
    const box = $('#tmQuestions'), have = $$('#tmQuestions [data-q]').map(e => e.dataset.q).join();
    if (have === open.map(q => q.id).join()) return; // keep what is being typed
    const drafts = Object.fromEntries($$('#tmQuestions [data-q]').map(e => [e.dataset.q, e.querySelector('textarea').value]));
    box.innerHTML = open.map(q => { const src = S.questions.find(x => x.id === q.parent); return `<div class="tm-q" data-q="${q.id}"><div><b>${esc(src?.team || q.team)}</b> <span class="lab">asked by ${esc(src?.from || q.from)}</span></div><div class="tm-qt">${esc(q.text)}</div><div class="row"><textarea placeholder="Your answer…">${esc(drafts[q.id] || '')}</textarea><button class="btn solid" data-answer>answer</button></div></div>`; }).join('');
  }
  $('#tmQuestions').addEventListener('click', (e) => {
    if (!e.target.closest('[data-answer]')) return;
    const c = e.target.closest('[data-q]'), ta = c.querySelector('textarea'); if (!ta.value.trim()) return ta.focus();
    send({ type: 'answer', qid: c.dataset.q, text: ta.value });
  });
  $('#tmQuestions').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.target.closest('[data-q]').querySelector('[data-answer]').click(); } });
  for (const ev of ['dragover', 'dragleave', 'drop']) $('#tmList').addEventListener(ev, (e) => {
    const d = e.target.closest('.tm-drop'); if (!d) return; e.preventDefault(); d.classList.toggle('over', ev === 'dragover');
    if (ev === 'drop') addSpecs(d.closest('.tm-card').dataset.team, [...e.dataTransfer.files]);
  });
  $('#tmSecNew').onclick = () => send({ type: 'createSecretary' });
  $('#tmNew').onclick = () => { $('#ntAccount').innerHTML = Accounts.options(''); $('#ntErr').textContent = ''; $('#ntHome').textContent = S.projectsHome; $('#newTeamModal').classList.add('show'); $('#ntName').focus(); };
  $('#ntCancel').onclick = () => $('#newTeamModal').classList.remove('show');
  $('#ntOk').onclick = () => { $('#ntErr').textContent = ''; $('#ntOk').disabled = true; send({ type: 'buildTeam', team: $('#ntName').value, dir: $('#ntDir').value, account: $('#ntAccount').value }); };
  function runLine(r) {
    const d = r.tasks.filter(t => t.status === 'done').length;
    return `<div class="tm-run"><span>${r.status === 'running' ? '<i class="dot running"></i>' : ''} run ${r.id} · ${d}/${r.tasks.length} tasks · ${esc(r.goal.slice(0, 70))}</span><button class="icon-btn" data-cancel="${r.id}">cancel</button></div>`;
  }
  $('#teamsBtn').onclick = () => { $('#teamsModal').classList.add('show'); renderTeams(); };
  $('#tmClose').onclick = () => $('#teamsModal').classList.remove('show');
  $('#tmSecretary').addEventListener('change', (e) => {
    const cur = agentsList().find(a => a.role === 'secretary');
    if (cur && cur.id !== e.target.value) send({ type: 'setRole', id: cur.id, role: 'worker' });
    if (e.target.value) send({ type: 'setRole', id: e.target.value, role: 'secretary' });
  });
  $('#tmBrief').onclick = () => send({ type: 'brief' });
  $('#tmList').addEventListener('change', (e) => {
    const team = e.target.closest('.tm-card').dataset.team;
    if (e.target.dataset.act === 'spec') { addSpecs(team, [...e.target.files]); e.target.value = ''; return; }
    if (e.target.dataset.act === 'specialty') return send({ type: 'teamMeta', team, specialty: e.target.value });
    if (e.target.dataset.act !== 'manager') return;
    const cur = agentsList().find(a => a.role === 'manager' && a.dept === team);
    if (cur && cur.id !== e.target.value) send({ type: 'setRole', id: cur.id, role: 'worker' });
    if (e.target.value) send({ type: 'setRole', id: e.target.value, role: 'manager' });
  });
  $('#tmList').addEventListener('click', (e) => {
    const card = e.target.closest('.tm-card'); if (!card) return;
    const team = card.dataset.team;
    const mb = e.target.closest('[data-act="mode"] button'); if (mb) { T.modes[team] = mb.dataset.m; renderTeams(); return; }
    const c = e.target.closest('[data-cancel]'); if (c) { const rid = c.dataset.cancel; askConfirm('cancel run', 'Cancel this run? Running tasks keep going, but the run is marked cancelled.', 'cancel run', 'keep run').then(ok => { if (ok) send({ type: 'cancelRun', rid }); }); return; }
    if (e.target.closest('[data-act="clear"]')) { askConfirm('clear context', `Clear the context of everyone in team ${team}? They forget their conversations but keep their roles and history.`, 'clear all').then(ok => { if (ok) send({ type: 'clearContext', target: 'dept:' + team }); }); return; }
    if (e.target.closest('[data-act="goal"]')) {
      const ta = card.querySelector('textarea'); const text = ta.value.trim() || (S.teamMeta[team]?.spec?.length ? 'Build the project described in the spec.' : ''); if (!text) return ta.focus();
      send({ type: 'teamGoal', team, text, mode: T.modes[team] || 'broadcast' }); ta.value = '';
    }
  });
  $('#tmList').addEventListener('keydown', (e) => { if (e.target.tagName === 'TEXTAREA' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); e.target.closest('.tm-card').querySelector('[data-act="goal"]').click(); } });

  // ------------------------------------------------------------ reports panel
  function renderReports() {
    $('#reportCount').textContent = T.reports.length ? `(${T.reports.length})` : '';
    if (!$('#reportsModal').classList.contains('show')) return;
    $$('#rpSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === T.view));
    const open = new Set($$('#rpBody details[open]').map(d => d.dataset.id));
    if (T.view === 'reports') {
      $('#rpBody').innerHTML = T.reports.length ? T.reports.slice().reverse().map((r, i) => `<details data-id="${r.id}" ${i === 0 || open.has(r.id) ? 'open' : ''}><summary><b>${esc(r.author)}</b> <span class="lab">${new Date(r.t).toLocaleString()} · ${ago(r.t)}</span></summary><div class="md">${md(r.text)}</div></details>`).join('')
        : `<div class="hk-empty">No reports yet. Pick a secretary in <b>teams</b>. They report after every team run, or click <b>brief me now</b>. Files are saved in <code>reports/</code>.</div>`;
    } else {
      $('#rpBody').innerHTML = T.runs.length ? T.runs.slice().reverse().map(r => `<details data-id="${r.id}" ${open.has(r.id) || r.status === 'running' ? 'open' : ''}>
        <summary><span class="rp-st ${r.status}">${r.status}</span> <b>${esc(r.team)}</b> ${r.manager ? `★ ${esc(r.manager)}` : `<span class="lab">no manager · ${esc(r.mode)}</span>`} · ${esc(r.goal.slice(0, 90))} <span class="lab">· ${ago(r.startedAt)}</span></summary>
        <div class="rp-run">
          <div class="lab">goal</div><div class="rp-goal">${esc(r.goal)}</div>
          <div class="lab">tasks (${r.tasks.length})</div>
          ${r.tasks.length ? r.tasks.map(t => `<div class="rp-task"><span class="rp-st ${t.status}">${t.status}</span> <b>${esc(t.worker)}</b> <span class="lab">${t.by ? 'from ' + esc(t.by) : ''}</span><div class="rp-prompt">${esc(t.prompt.slice(0, 400))}</div>${t.output ? `<pre>${esc(t.output.slice(-1500))}</pre>` : ''}</div>`).join('') : '<div class="hk-empty">no tasks yet</div>'}
          ${r.notes.length ? `<div class="lab">manager notes</div>${r.notes.map(n => `<div class="rp-note">${esc(n.text)}</div>`).join('')}` : ''}
          ${r.summary ? `<div class="lab">summary</div><div class="rp-goal">${esc(r.summary)}</div>` : ''}
        </div></details>`).join('') : `<div class="hk-empty">No team runs yet. Assign a goal in <b>teams</b>.</div>`;
    }
  }
  // tiny, safe markdown: headings, bullets, bold, code — everything escaped first
  function md(src) {
    return esc(src).split('\n').map(l => {
      if (/^###?\s/.test(l)) return `<div class="md-h">${l.replace(/^#+\s/, '')}</div>`;
      if (/^#\s/.test(l)) return `<div class="md-h1">${l.slice(2)}</div>`;
      if (/^\s*[-*]\s/.test(l)) return `<div class="md-li">• ${l.replace(/^\s*[-*]\s/, '')}</div>`;
      return l.trim() ? `<div>${l}</div>` : '<div class="md-gap"></div>';
    }).join('').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  }
  $('#reportsBtn').onclick = () => { $('#reportsModal').classList.add('show'); renderReports(); };
  $('#rpClose').onclick = () => $('#reportsModal').classList.remove('show');
  $('#rpSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { T.view = b.dataset.v; renderReports(); } });

  window.TeamsUI = {
    onMessage(m) {
      if (m.questions) S.questions = m.questions; // this runs before app.js stores the message
      if (m.teamMeta) S.teamMeta = m.teamMeta;
      if (m.type === 'hello') { T.runs = m.runs || []; T.reports = m.reports || []; }
      if (m.type === 'run') { const i = T.runs.findIndex(r => r.id === m.run.id); if (i >= 0) T.runs[i] = m.run; else T.runs.push(m.run); }
      if (m.type === 'report') T.reports.push(m.report);
      if (m.type === 'hello' || m.type === 'questions') renderQuestions();
      if (m.type === 'teamBuilt') { $('#ntOk').disabled = false; if (m.error) $('#ntErr').textContent = m.error; else { $('#newTeamModal').classList.remove('show'); $('#ntName').value = $('#ntDir').value = ''; } }
      if (['hello', 'run', 'report', 'agent', 'removed', 'teamMeta'].includes(m.type)) { renderReports(); if (!$('#tmList').contains(document.activeElement) || m.type !== 'agent') renderTeams(); }
    },
  };
})();
