// Agent hooks: when <event> happens to an agent matching <scope>, run <action>.
// Stored in hooks.json. Shell commands receive event data as HOOK_* env vars only
// (never interpolated into the command line), so agent output cannot inject shell code.
'use strict';
const fs = require('fs');
const store = require('./store');
const path = require('path');
const { spawn } = require('child_process');

const EVENTS = {
  spawn: 'agent spawned',
  prompt: 'prompt sent to agent',
  done: 'task complete (agent went idle)',
  output: 'output line matches regex',
  exit: 'process exited',
  pipeline_done: 'pipeline complete',
  notify: 'secretary has a message for you',
};
const ACTIONS = ['command', 'prompt', 'webhook', 'interrupt', 'restart', 'log'];
const MAX_DEPTH = 3;           // hook → prompt → hook … chains stop here
const OUT_LIMIT = 4000;

module.exports = function createHooks(ctx) {
  // ctx: { file, isWin, agents, resolveTargets, dispatch, interrupt, restart, event, emit, lastOutput }
  let hooks = [];
  const lastRun = new Map();   // hook id -> timestamp (cooldown)
  const runs = [];             // recent run results for the UI

  hooks = store.load(ctx.file, []);
  const save = () => store.save(ctx.file, hooks);

  function normalize(h) {
    const id = h.id || Math.random().toString(36).slice(2, 8);
    return {
      id, name: String(h.name || 'hook').slice(0, 60), enabled: h.enabled !== false,
      event: EVENTS[h.event] ? h.event : 'done',
      scope: String(h.scope || 'all'),               // all | <agentId> | project:<name> | dept:<group>
      match: String(h.match || ''),                   // regex, used by "output"
      cooldownMs: Math.max(0, Number(h.cooldownMs ?? 2000)),
      action: {
        type: ACTIONS.includes(h.action?.type) ? h.action.type : 'log',
        command: String(h.action?.command || ''),     // command
        cwd: String(h.action?.cwd || ''),             // command: '' = agent cwd
        target: String(h.action?.target || 'self'),   // prompt/interrupt/restart: self | all | idle | <id> | project:x | dept:x
        text: String(h.action?.text || ''),           // prompt/log text with {{vars}}
        url: String(h.action?.url || ''),             // webhook
      },
    };
  }

  function inScope(h, a) {
    if (h.scope === 'all') return true;
    if (!a) return false;
    if (h.scope.startsWith('project:')) return a.project === h.scope.slice(8);
    if (h.scope.startsWith('dept:')) return a.dept === h.scope.slice(5);
    return a.id === h.scope;
  }

  function vars(evt, a, data) {
    return {
      event: evt, agent: a?.name || '', agent_id: a?.id || '', project: a?.project || '', group: a?.dept || '',
      cwd: a?.cwd || '', status: a?.status || '', prompt: data.prompt || '', output: data.output ?? '',
      line: data.line || '', match: data.match || '', exit_code: data.exitCode ?? '', pipeline: data.pipeline || '',
    };
  }
  const fill = (s, v) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in v ? String(v[k]) : m));

  function record(h, v, ok, detail) {
    const r = { t: Date.now(), hookId: h.id, hook: h.name, event: v.event, agent: v.agent, ok, detail: String(detail || '').slice(-OUT_LIMIT) };
    runs.push(r); if (runs.length > 50) runs.shift();
    ctx.emit({ type: 'hookrun', run: r });
    ctx.event(ok ? 'hook' : 'warn', `hook "${h.name}" (${v.event}${v.agent ? ' · ' + v.agent : ''}) ${ok ? 'ran' : 'failed'}${detail && !ok ? ': ' + String(detail).split('\n')[0].slice(0, 100) : ''}`, v.agent_id || null);
  }

  function run(h, evt, a, data = {}, depth = 0, force = false) {
    const v = vars(evt, a, data);
    if (!force) {
      const last = lastRun.get(h.id) || 0;
      if (Date.now() - last < h.cooldownMs) return;
      lastRun.set(h.id, Date.now());
    }
    const act = h.action;
    try {
      if (act.type === 'log') return record(h, v, true, fill(act.text || '{{event}} {{agent}}', v));
      if (act.type === 'command') {
        if (!act.command.trim()) return record(h, v, false, 'no command set');
        const env = { ...process.env };
        for (const [k, val] of Object.entries(v)) env['HOOK_' + k.toUpperCase()] = String(val);
        const cwd = act.cwd && fs.existsSync(act.cwd) ? act.cwd : (a?.cwd || process.cwd());
        const child = ctx.isWin
          ? spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', act.command], { cwd, env, windowsHide: true })
          : spawn('sh', ['-c', act.command], { cwd, env });
        let out = '';
        const add = (d) => { out += d; if (out.length > OUT_LIMIT * 2) out = out.slice(-OUT_LIMIT); };
        child.stdout.on('data', add); child.stderr.on('data', add);
        const timer = setTimeout(() => { try { child.kill(); } catch {} }, 120_000);
        child.on('error', (e) => { clearTimeout(timer); record(h, v, false, e.message); });
        child.on('close', (code) => { clearTimeout(timer); record(h, v, code === 0, `exit ${code}\n${out.trim()}`); });
        return;
      }
      if (act.type === 'webhook') {
        if (!/^https?:\/\//i.test(act.url)) return record(h, v, false, 'webhook url must start with http(s)://');
        fetch(act.url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ hook: h.name, ...v, output: String(v.output).slice(-OUT_LIMIT) }), signal: AbortSignal.timeout(15000) })
          .then(r => record(h, v, r.ok, `HTTP ${r.status}`)).catch(e => record(h, v, false, e.message));
        return;
      }
      // agent-directed actions
      const targets = act.target === 'self' ? (a ? [a] : []) : ctx.resolveTargets(act.target);
      if (!targets.length) return record(h, v, false, `no agents match target "${act.target}"`);
      if (act.type === 'prompt') {
        if (depth >= MAX_DEPTH) return record(h, v, false, `stopped: hook chain deeper than ${MAX_DEPTH}`);
        const text = fill(act.text, v);
        if (!text.trim()) return record(h, v, false, 'empty prompt');
        for (const t of targets) ctx.dispatch(t, text, `hook ${h.name}`, depth + 1);
        return record(h, v, true, `sent to ${targets.map(t => t.name).join(', ')}`);
      }
      if (act.type === 'interrupt') { targets.forEach(ctx.interrupt); return record(h, v, true, `interrupted ${targets.map(t => t.name).join(', ')}`); }
      if (act.type === 'restart') { targets.forEach(t => setTimeout(() => ctx.restart(t), 300)); return record(h, v, true, `restarting ${targets.map(t => t.name).join(', ')}`); }
    } catch (e) { record(h, v, false, e.message); }
  }

  // Called by the server at each lifecycle point.
  function fire(evt, a, data = {}, depth = 0) {
    for (const h of hooks) {
      if (!h.enabled || h.event !== evt || !inScope(h, a)) continue;
      if (evt === 'output') {
        let re; try { re = new RegExp(h.match || '.^', 'i'); } catch { continue; }
        const m = String(data.line || '').match(re); if (!m) continue;
        run(h, evt, a, { ...data, match: m[0] }, depth);
      } else run(h, evt, a, data, depth);
    }
  }
  const wantsOutput = () => hooks.some(h => h.enabled && h.event === 'output');

  return {
    EVENTS, ACTIONS, fire, wantsOutput,
    list: () => hooks, runs: () => runs,
    upsert(h) { const n = normalize(h); const i = hooks.findIndex(x => x.id === n.id); if (i >= 0) hooks[i] = n; else hooks.push(n); save(); return n; },
    remove(id) { hooks = hooks.filter(h => h.id !== id); save(); },
    test(id, a) {
      const h = hooks.find(x => x.id === id); if (!h) return;
      const sample = { prompt: '(test prompt)', output: a ? ctx.lastOutput(a) : '(test output)', line: '(test line)', match: '(test)', exitCode: 0, pipeline: '(test)' };
      run(h, h.event, a, sample, 0, true);
    },
  };
};
