// hooks editor
'use strict';
(() => {
  const H = { list: [], runs: [], events: {}, sel: null, draft: null };
  const VARS = ['agent', 'agent_id', 'project', 'group', 'cwd', 'status', 'prompt', 'output', 'line', 'match', 'exit_code', 'pipeline', 'event'];
  const blank = () => ({ id: '', name: 'new hook', enabled: true, event: 'done', scope: 'all', match: '', cooldownMs: 2000, action: { type: 'log', command: '', cwd: '', target: 'self', text: '{{agent}} finished: {{prompt}}', url: '' } });
  const PRESETS = [
    { label: 'log when any agent finishes', hook: { name: 'log on done', event: 'done', action: { type: 'log', text: '{{agent}} finished "{{prompt}}"' } } },
    { label: 'run tests after a task', hook: { name: 'tests after task', event: 'done', action: { type: 'command', command: 'npm test' } } },
    { label: 'hand output to a reviewer agent', hook: { name: 'review handoff', event: 'done', action: { type: 'prompt', target: '', text: 'Review this output from {{agent}} and list problems:\n{{output}}' } } },
    { label: 'restart an agent when it exits', hook: { name: 'auto-restart', event: 'exit', cooldownMs: 10000, action: { type: 'restart', target: 'self' } } },
    { label: 'interrupt on "rate limit" in output', hook: { name: 'stop on rate limit', event: 'output', match: 'rate.?limit', cooldownMs: 30000, action: { type: 'interrupt', target: 'self' } } },
    { label: 'webhook when a pipeline completes', hook: { name: 'pipeline webhook', event: 'pipeline_done', action: { type: 'webhook', url: 'https://example.com/hook' } } },
  ];

  const evLabel = (e) => H.events[e] || e;
  const actLabel = (a) => ({ command: 'run', prompt: 'prompt →', webhook: 'POST', interrupt: 'interrupt', restart: 'restart', log: 'log' }[a.type]);
  function scopeLabel(s) {
    if (s === 'all') return 'all agents';
    if (s.startsWith('project:')) return 'project ' + s.slice(8);
    if (s.startsWith('dept:')) return 'team ' + s.slice(5);
    return S.agents.get(s)?.name || 'agent ' + s;
  }
  function targetOptions(sel, withSelf) {
    const agents = S.order.map(id => S.agents.get(id)).filter(Boolean);
    const projects = [...new Set(agents.map(a => a.project))], groups = [...new Set(agents.map(a => a.dept))];
    let h = withSelf ? `<option value="self">the agent that triggered it</option><option value="all">all agents</option><option value="idle">all idle agents</option>` : `<option value="all">all agents</option>`;
    if (projects.length) h += `<optgroup label="projects">${projects.map(p => `<option value="project:${esc(p)}">project: ${esc(p)}</option>`).join('')}</optgroup>`;
    if (groups.length) h += `<optgroup label="teams">${groups.map(g => `<option value="dept:${esc(g)}">team: ${esc(g)}</option>`).join('')}</optgroup>`;
    if (agents.length) h += `<optgroup label="agents">${agents.map(a => `<option value="${a.id}">${esc(a.name)}</option>`).join('')}</optgroup>`;
    if (withSelf && !sel) h = `<option value="">choose…</option>` + h;
    const el = document.createElement('select'); el.innerHTML = h;
    if (sel && ![...el.options].some(o => o.value === sel)) h += `<option value="${esc(sel)}">${esc(scopeLabel(sel))} (gone)</option>`;
    return h;
  }

  function renderList() {
    $('#hookCount').textContent = H.list.length ? `(${H.list.filter(h => h.enabled).length})` : '';
    $('#hkList').innerHTML = H.list.length ? H.list.map(h => `<div class="hk-item ${h.enabled ? '' : 'off'} ${H.sel === h.id ? 'sel' : ''}" data-id="${h.id}">
      <input type="checkbox" ${h.enabled ? 'checked' : ''} title="enabled">
      <div style="min-width:0"><div class="nm">${esc(h.name)}</div><div class="d">${esc(h.event)} · ${esc(scopeLabel(h.scope))} → ${esc(actLabel(h.action))}</div></div></div>`).join('')
      : `<div class="hk-empty">no hooks yet</div>`;
  }
  function renderRuns() {
    $('#hkRuns').innerHTML = H.runs.length ? H.runs.slice().reverse().map(r => {
      const d = new Date(r.t);
      return `<div class="hk-run ${r.ok ? '' : 'fail'}"><time>${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}</time><span class="s">${r.ok ? '✓' : '✗'}</span>
        <div><span>${esc(r.hook)}</span> <span style="color:var(--dim)">${esc(r.event)}${r.agent ? ' · ' + esc(r.agent) : ''}</span>${r.detail ? `<pre>${esc(r.detail)}</pre>` : ''}</div></div>`;
    }).join('') : `<div class="hk-empty">nothing has run yet</div>`;
  }
  function fillForm() {
    const h = H.draft;
    $('#hkEvent').innerHTML = Object.entries(H.events).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
    $('#hkScope').innerHTML = targetOptions(h.scope, false);
    $('#hkTarget').innerHTML = targetOptions(h.action.target, true);
    $('#hkName').value = h.name; $('#hkEnabled').checked = h.enabled; $('#hkEvent').value = h.event; $('#hkScope').value = h.scope;
    $('#hkMatch').value = h.match; $('#hkCooldown').value = h.cooldownMs; $('#hkAction').value = h.action.type;
    $('#hkTarget').value = h.action.target; $('#hkCommand').value = h.action.command; $('#hkCwd').value = h.action.cwd;
    $('#hkText').value = h.action.text; $('#hkUrl').value = h.action.url;
    $('#hkDelete').disabled = !h.id; $('#hkTest').disabled = !h.id;
    syncFields();
  }
  function syncFields() {
    const t = $('#hkAction').value;
    $$('#hkForm [data-for]').forEach(el => el.hidden = !el.dataset.for.split(' ').includes(t));
    $('#hkMatchRow').hidden = $('#hkEvent').value !== 'output';
    $('#hkVars').innerHTML = t === 'command'
      ? `Event data is passed as env vars: ${VARS.map(v => `<code>HOOK_${v.toUpperCase()}</code>`).join(' ')}. Read them as <code>$env:HOOK_OUTPUT</code> in PowerShell, or <code>"$HOOK_OUTPUT"</code> in sh. They are never pasted into the command itself.`
      : t === 'prompt' || t === 'log' || t === 'webhook'
        ? (t === 'webhook' ? 'POSTs JSON with: ' : 'Placeholders: ') + VARS.map(v => `<code>{{${v}}}</code>`).join(' ') + (t === 'prompt' ? '. A hook-sent prompt can trigger more hooks, up to 3 levels deep.' : '')
        : '';
  }
  function readForm() {
    return {
      ...H.draft, name: $('#hkName').value.trim() || 'hook', enabled: $('#hkEnabled').checked, event: $('#hkEvent').value, scope: $('#hkScope').value,
      match: $('#hkMatch').value, cooldownMs: +$('#hkCooldown').value || 0,
      action: { type: $('#hkAction').value, target: $('#hkTarget').value, command: $('#hkCommand').value, cwd: $('#hkCwd').value.trim(), text: $('#hkText').value, url: $('#hkUrl').value.trim() },
    };
  }
  function select(id) { H.sel = id; const h = H.list.find(x => x.id === id); H.draft = h ? structuredClone(h) : blank(); fillForm(); renderList(); }
  function validate(h) {
    if (h.event === 'output') { if (!h.match) return 'Set a regex for "output matches".'; try { new RegExp(h.match); } catch (e) { return 'Invalid regex: ' + e.message; } }
    if (h.action.type === 'command' && !h.action.command.trim()) return 'Enter a command.';
    if (h.action.type === 'prompt' && (!h.action.target || !h.action.text.trim())) return 'Choose a target and enter the prompt text.';
    if (h.action.type === 'webhook' && !/^https?:\/\//i.test(h.action.url)) return 'The webhook url must start with http:// or https://';
    if (['interrupt', 'restart'].includes(h.action.type) && !h.action.target) return 'Choose a target.';
    if (h.action.type === 'prompt' && h.event === 'prompt' && h.action.target === 'self') return 'A "prompt sent" hook that prompts the same agent would loop; pick another target.';
    return '';
  }

  // events
  $('#hooksBtn').onclick = () => { $('#hooksModal').classList.add('show'); if (!H.draft) select(H.list[0]?.id || null); else fillForm(); renderRuns(); };
  $('#hkClose').onclick = () => $('#hooksModal').classList.remove('show');
  $('#hkNew').onclick = () => select(null);
  $('#hkPresets').innerHTML = PRESETS.map((p, i) => `<button data-i="${i}">+ ${esc(p.label)}</button>`).join('');
  $('#hkPresets').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const p = PRESETS[+b.dataset.i].hook, base = blank();
    H.sel = null; H.draft = { ...base, ...p, action: { ...base.action, ...p.action } }; fillForm(); renderList();
  });
  $('#hkList').addEventListener('click', (e) => {
    const it = e.target.closest('.hk-item'); if (!it) return;
    const h = H.list.find(x => x.id === it.dataset.id);
    if (e.target.matches('input[type=checkbox]')) { send({ type: 'hookSave', hook: { ...h, enabled: e.target.checked } }); return; }
    select(it.dataset.id);
  });
  $('#hkAction').addEventListener('change', syncFields);
  $('#hkEvent').addEventListener('change', syncFields);
  $('#hkSave').onclick = () => { const h = readForm(); const err = validate(h); if (err) return showNotice('hook not saved', err); send({ type: 'hookSave', hook: h }); };
  $('#hkDelete').onclick = async () => {
    const hid = H.draft?.id; if (!hid || !await askConfirm('delete hook', `Delete hook "${H.draft.name}"?`, 'delete')) return;
    send({ type: 'hookDelete', hid }); H.sel = null; H.draft = blank(); fillForm();
  };
  $('#hkTest').onclick = () => {
    if (!H.draft?.id) return;
    const h = H.list.find(x => x.id === H.draft.id);
    const agent = S.order.map(id => S.agents.get(id)).find(a => a && (h.scope === 'all' || h.scope === a.id || h.scope === 'project:' + a.project || h.scope === 'dept:' + a.dept));
    send({ type: 'hookTest', hid: h.id, id: agent?.id });
  };

  window.HooksUI = {
    onMessage(m) {
      if (m.type === 'hello') { H.list = m.hooks || []; H.runs = m.hookRuns || []; H.events = m.hookEvents || {}; renderList(); }
      if (m.type === 'hooks') { H.list = m.hooks; renderList(); }
      if (m.type === 'hookSaved') { H.sel = m.id; const h = H.list.find(x => x.id === m.id); if (h) { H.draft = structuredClone(h); fillForm(); } renderList(); }
      if (m.type === 'hookrun') { H.runs.push(m.run); if (H.runs.length > 50) H.runs.shift(); if ($('#hooksModal').classList.contains('show')) renderRuns(); }
    },
  };
})();
