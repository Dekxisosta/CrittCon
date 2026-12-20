// agent profile: stats, task history, logs, live output
'use strict';
(() => {
  const P = { id: null, data: null, view: 'tasks', timer: null };
  const dur = (ms) => { if (!ms || ms < 0) return '—'; const s = Math.round(ms / 1000); if (s < 60) return s + 's'; const m = Math.floor(s / 60); if (m < 60) return `${m}m ${s % 60}s`; const h = Math.floor(m / 60); return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`; };
  const time = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const day = (t) => new Date(t).toLocaleDateString([], { month: 'short', day: 'numeric' });

  function open(id) {
    if (!S.agents.has(id)) return;
    P.id = id; P.data = null; P.view = 'tasks';
    $('#profileModal').classList.add('show');
    render(); request();
    clearInterval(P.timer); P.timer = setInterval(() => { if ($('#profileModal').classList.contains('show')) request(); else clearInterval(P.timer); }, 2000);
  }
  const request = () => P.id && send({ type: 'profile', id: P.id });
  const close = () => { $('#profileModal').classList.remove('show'); clearInterval(P.timer); P.id = null; };

  function render() {
    const a = S.agents.get(P.id); if (!a) return close();
    const d = P.data, info = d?.info || a;
    applyAvatar($('#prAv'), a);
    $('#prName').innerHTML = `${a.role === 'manager' ? '★ ' : a.role === 'secretary' ? '✎ ' : ''}${esc(a.name)}`;
    $('#prSub').textContent = `${a.role || 'worker'} · team ${a.dept} · project ${a.project} · ${a.cmd || 'shell'} · ${a.cwd}`;
    { const sel = $('#prAccount'); sel.hidden = a.kind !== 'claude' && !a.account; if (document.activeElement !== sel) sel.innerHTML = Accounts.options(a.account); }
    $('#prInt').disabled = $('#prRestart').disabled = a.alive === false && false;
    const hist = d?.history || [];
    const done = hist.filter(h => h.status === 'done');
    const avg = done.length ? done.reduce((s, h) => s + (h.endedAt - h.t), 0) / done.length : 0;
    const st = a.alive === false ? 'exited' : uiState(a.status);
    const tk = a.tokens || {}, fmt = (n) => n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(n || 0);
    const isShell = a.kind === 'shell' || a.kind === 'process';
    const stats = [
      ['model', esc((a.model || '').replace(/^claude-/, '') || (isShell ? 'none (shell)' : 'unknown')), a.model ? `from ${esc(a.modelSrc)}` : isShell ? 'plain shell, no model' : 'shown after its first reply'],
      ['effort', esc(a.effort || '—'), a.effort ? `from ${esc(a.modelSrc)}` : isShell ? '' : 'not reported yet'],
      ['tokens out', fmt(tk.output), tk.turns ? `${fmt(tk.thinking)} thinking · ${tk.turns} replies` : 'from transcript'],
      ['tokens in', fmt((tk.input || 0) + (tk.cacheRead || 0) + (tk.cacheWrite || 0)), tk.turns ? `${fmt(tk.cacheRead)} cached · ${fmt(tk.input)} new` : 'from transcript'],
      ['status', `<i class="dot ${st}"></i>${esc(st)}`, esc(a.activity || '')],
      ['uptime', dur(info.uptimeMs ?? (Date.now() - a.createdAt)), `since ${time(a.createdAt)}`],
      ['tasks done', a.completed ?? 0, `${hist.length} prompts received`],
      ['failed', hist.filter(h => h.status === 'failed').length, `${hist.filter(h => h.status === 'interrupted' || h.status === 'superseded').length} interrupted`],
      ['avg task', dur(avg), done.length ? `over ${done.length} tasks` : 'no finished tasks'],
      ['queue', a.queue?.length ?? 0, a.queue?.length ? esc(a.queue[0].text.slice(0, 40)) : 'empty'],
      ['stability', `${a.stability ?? 100}%`, `<span class="pf-bar"><i style="width:${a.stability ?? 100}%"></i></span>`],
      ['last output', dur(Date.now() - a.lastOutput) + ' ago', `${a.kind}${info.transcript ? ' · transcript' : ''}`],
    ];
    $('#prStats').innerHTML = stats.map(([k, v, s]) => `<div class="pf-stat"><div class="lab">${k}</div><div class="pf-v">${v}</div><div class="pf-s">${s}</div></div>`).join('');
    $$('#prSeg button').forEach(b => b.classList.toggle('on', b.dataset.v === P.view));
    const body = $('#prBody');
    const keepOpen = new Set($$('#prBody details[open]').map(x => x.dataset.id));
    const atBottom = body.scrollHeight - body.scrollTop - body.clientHeight < 30;
    if (!d) { body.innerHTML = '<div class="hk-empty">loading…</div>'; $('#prCount').textContent = ''; return; }
    if (P.view === 'tasks') {
      $('#prCount').textContent = `${hist.length} task${hist.length === 1 ? '' : 's'}`;
      body.innerHTML = hist.length ? hist.slice().reverse().map((h, i) => {
        const live = h.status === 'running' && d.current?.id === h.id;
        const out = live ? d.current.output : h.output;
        const length = h.endedAt ? dur(h.endedAt - h.t) : live ? dur(Date.now() - h.t) + '…' : '';
        return `<details data-id="${h.id}" ${keepOpen.has(h.id) || (i === 0 && !keepOpen.size) ? 'open' : ''}>
          <summary><span class="rp-st ${h.status}">${h.status}</span> <span class="lab">${day(h.t)} ${time(h.t)} · ${length} · ${esc(h.source)}${h.model || h.effort ? ` · ${esc([(h.model || '').replace(/^claude-/, ''), h.effort].filter(Boolean).join(' · '))}` : ''}</span><div class="pf-prompt1">${esc(h.prompt.split('\n')[0].slice(0, 140))}</div></summary>
          ${h.prompt.includes('\n') || h.prompt.length > 140 ? `<div class="lab">prompt</div><pre>${esc(h.prompt)}</pre>` : ''}
          <div class="lab">${live ? 'output so far' : 'result'}</div><pre>${out ? esc(out) : '(no output)'}</pre>
        </details>`;
      }).join('') : '<div class="hk-empty">No tasks yet. Send it a prompt, or assign it a team goal.</div>';
    } else if (P.view === 'log') {
      $('#prCount').textContent = `${d.log.length} entries`;
      body.innerHTML = d.log.length ? `<div class="pf-log">${d.log.map(e => `<div class="lg ${e.level}"><span class="lab">${time(e.t)}</span> ${esc(e.text)}</div>`).join('')}</div>` : '<div class="hk-empty">No log entries for this agent.</div>';
      if (atBottom) body.scrollTop = body.scrollHeight;
    } else {
      $('#prCount').textContent = d.current ? 'current task' : 'idle';
      body.innerHTML = `<pre class="pf-live">${esc(d.current?.output || '(no task running; open the terminal for the full screen)')}</pre>`;
      body.scrollTop = body.scrollHeight;
    }
  }

  $('#prClose').onclick = close;
  $('#profileModal').addEventListener('mousedown', (e) => { if (e.target.id === 'profileModal') close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && P.id) close(); });
  $('#prSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { P.view = b.dataset.v; render(); } });
  $('#prTerm').onclick = () => { const id = P.id; close(); openTerm(id); };
  $('#prIcon').onclick = () => { const id = P.id; close(); openIcon(id); };
  $('#prInt').onclick = () => send({ type: 'interrupt', target: P.id });
  $('#prRestart').onclick = async () => { const id = P.id; if (await askConfirm('restart agent', 'Restart this agent? Its shell process is killed and started again.', 'restart')) send({ type: 'restart', id }); };
  async function move(id, value, error) {
    const a = S.agents.get(id); if (!a) return;
    const folders = [...new Set([...S.agents.values()].map(x => x.cwd))].filter(c => c !== a.cwd);
    const cwd = await askText('move agent', `Move ${a.name} to another project folder. It restarts there with a fresh session: any running task stops and its queue is cleared.`, 'move', { value: value ?? a.cwd, placeholder: 'full path to the project folder', options: folders, error });
    if (cwd !== null) send({ type: 'move', id, cwd });
  }
  $('#prAccount').onchange = async (e) => {
    const a = S.agents.get(P.id), account = e.target.value; e.target.blur(); if (!a) return;
    if (await askConfirm('change account', `Run ${a.name} with the ${Accounts.nameOf(account)} account? It restarts with a fresh context: any running task stops and its queue is cleared.`, 'change')) send({ type: 'setAccount', id: a.id, account });
    else render();
  };
  $('#prClear').onclick = () => { const a = S.agents.get(P.id); if (a) confirmClear(a); };
  $('#prMove').onclick = () => move(P.id);
  $('#prKill').onclick = async () => { const a = S.agents.get(P.id); if (a && await confirmKill(a) && P.id === a.id) close(); };

  window.Profile = {
    open,
    onMessage(m) {
      if (m.type === 'moveResult') { if (m.error) move(m.id, m.cwd, m.error); else open(m.id); return; }
      if (!P.id) return;
      if (m.type === 'profile' && m.id === P.id) { P.data = m; render(); }
      else if (m.type === 'agent' && m.agent.id === P.id) render();
      else if (m.type === 'removed' && m.id === P.id) close();
    },
  };
})();
