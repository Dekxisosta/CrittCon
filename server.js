// agent console server
// PTY-backed terminals + websocket bridge + task queues + pipelines + Claude transcript watcher.
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const pty = require('node-pty');
const crypto = require('crypto');
const createProjects = require('./projects');
const createAccounts = require('./accounts');
const BIN_DIR = path.join(__dirname, 'bin');
const tokens = new Map(); // agent token -> agent id (for the `team` CLI)
// Per-agent task history (prompts, results), persisted across restarts.
const HISTORY_FILE = path.join(__dirname, 'history.json');
const store = require('./store');
const historyStore = store.load(HISTORY_FILE, {});
let histT = null;
function saveHistory() { clearTimeout(histT); histT = setTimeout(() => { for (const a of agents.values()) historyStore[a.id] = a.history.slice(-100); store.save(HISTORY_FILE, historyStore, 0); }, 500); }
const { Terminal: HeadlessTerm } = require('@xterm/headless');

const PORT = Number(process.env.PORT || 4777);
const ROSTER_FILE = path.join(__dirname, 'roster.json');
const SCROLLBACK = 200_000; // chars of raw output kept per agent
const isWin = process.platform === 'win32';
const SHELL = process.env.NIDUS_SHELL || (isWin ? 'powershell.exe' : (process.env.SHELL || 'bash'));
const SHELL_ARGS = isWin ? ['-NoLogo'] : ['-l'];

// ---------------------------------------------------------------- helpers
const uid = () => Math.random().toString(36).slice(2, 8).toUpperCase();
const now = () => Date.now();
const stripAnsi = (s) => s
  .replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '')
  .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
  .replace(/\x1b[@-Z\\-_]/g, '')
  .replace(/\r(?!\n)/g, '\n');

const GRADES = ['DORMANT', 'VOLATILE', 'HOSTILE', 'CATACLYSM', 'APOCRYPHA'];
const DEPARTMENTS = ['general', 'build', 'review', 'research', 'ops'];

// ---------------------------------------------------------------- state
const agents = new Map();   // id -> Agent
const pipelines = new Map(); // id -> Pipeline
const clients = new Set();
const log = [];             // event log (last 300)
const stats = { dispatched: 0, completed: 0, failed: 0, day: 1, startedAt: now() };

function emit(msg, except) {
  const data = JSON.stringify(msg);
  for (const ws of clients) if (ws !== except && ws.readyState === 1) ws.send(data);
}
function event(level, text, agentId) {
  const e = { t: now(), level, text, agentId: agentId || null };
  log.push(e); if (log.length > 300) log.shift();
  emit({ type: 'log', entry: e });
}

function publicAgent(a) {
  return {
    id: a.id, name: a.name, dept: a.dept, grade: a.grade, cmd: a.cmd, cwd: a.cwd,
    status: a.status, activity: a.activity, alive: a.alive, queue: a.queue,
    quietMs: a.quietMs, createdAt: a.createdAt, lastOutput: a.lastOutput,
    completed: a.completed, stability: a.stability, kind: a.kind,
    portrait: a.portrait, pfx: a.pfx, pfy: a.pfy, pzoom: a.pzoom, color: a.color, project: a.project,
    projectRoot: a.projectOverride ? null : a.projectRoot, roomKey: a.projectOverride ? 'label:' + a.projectOverride : a.projectRoot.toLowerCase(),
    account: a.account, temp: a.temp, asleep: a.asleep, waiting: !!a.waiting, spent: a.spent,
    role: a.role, currentTask: a.currentTask || null,
    model: a.model || null, effort: a.effort || null, modelSrc: a.modelSrc || null, tokens: a.tokens,
  };
}
function pushAgent(a) { emit({ type: 'agent', agent: publicAgent(a) }); }

let restoring = true; // don't save a half-restored list
function saveRoster() {
  if (restoring) return;
  const roster = [...agents.values()].filter(a => !a.temp).map(a => ({ account: a.account, lazy: a.lazy || undefined, id: a.id, name: a.name, dept: a.dept, grade: a.grade, cmd: a.cmd, cwd: a.cwd, quietMs: a.quietMs, portrait: a.portrait, pfx: a.pfx, pfy: a.pfy, pzoom: a.pzoom, color: a.color, project: a.projectOverride || '', role: a.role }));
  store.save(ROSTER_FILE, roster);
}

// ---------------------------------------------------------------- agents
// Project = name of the nearest git root above cwd, else the cwd folder name.
function projectRoot(cwd) {
  let d = path.resolve(cwd);
  for (;;) { if (fs.existsSync(path.join(d, '.git'))) return createProjects.mainRepo(d); const up = path.dirname(d); if (up === d) return path.resolve(cwd); d = up; }
}
function projectOf(cwd) {
  let d = path.resolve(cwd);
  for (;;) {
    if (fs.existsSync(path.join(d, '.git'))) return path.basename(createProjects.mainRepo(d));
    const up = path.dirname(d); if (up === d) break; d = up;
  }
  return path.resolve(cwd) === os.homedir() ? '~' : path.basename(cwd) || cwd;
}
// Model / effort from launch flags: --model X, -m X, --effort X, codex -c model_reasoning_effort=X.
function flagsOf(cmd) {
  const c = ' ' + (cmd || '') + ' ', pick = (re) => (c.match(re) || [])[1] || null;
  const unq = (v) => v && v.replace(/^['"]|['"]$/g, '');
  return {
    model: unq(pick(/\s(?:--model|-m)[=\s]+("[^"]+"|'[^']+'|[^\s]+)/)),
    effort: unq(pick(/\s(?:--effort|--reasoning-effort)[=\s]+("[^"]+"|'[^']+'|[^\s]+)/) || pick(/model_reasoning_effort\s*=\s*"?([\w-]+)/)),
  };
}
function detectKind(cmd) {
  const c = (cmd || '').trim().toLowerCase();
  if (/^claude(\.exe|\.cmd)?\s+auth\b/.test(c)) return 'process';
  if (/^claude(\.exe|\.cmd)?(\s|$)/.test(c)) return 'claude';
  if (/^(copilot|gh copilot)/.test(c)) return 'copilot';
  if (/^(codex|gemini|aider|kiro)/.test(c)) return c.split(/\s/)[0];
  return c ? 'process' : 'shell';
}

function createAgent(opts = {}) {
  const id = opts.id || uid();
  const cwd = opts.cwd && fs.existsSync(opts.cwd) ? opts.cwd : os.homedir();
  const a = {
    id,
    name: (opts.name || `agent-${id.toLowerCase()}`).slice(0, 24),
    dept: opts.dept || DEPARTMENTS[agents.size % DEPARTMENTS.length],
    grade: GRADES.includes(opts.grade) ? opts.grade : GRADES[Math.min(4, Math.floor(Math.random() * 3))],
    cmd: opts.cmd || '',
    cwd,
    kind: detectKind(opts.cmd),
    account: String(opts.account || ''), temp: !!opts.temp, lazy: !!opts.lazy, asleep: !!opts.lazy, launchedAt: now(), launches: 0, // lazy agents start their tool on the first task. account: Claude account id ('' = default login); temp agents aren't saved
    quietMs: Number(opts.quietMs) || 3500,
    portrait: opts.portrait || '', pfx: opts.pfx ?? 50, pfy: opts.pfy ?? 30, pzoom: opts.pzoom ?? 100,
    color: opts.color || '#f2f2f2', projectOverride: (opts.project || '').trim(), project: (opts.project || '').trim() || projectOf(cwd), projectRoot: projectRoot(cwd),
    role: ['worker', 'manager', 'secretary'].includes(opts.role) ? opts.role : 'worker',
    ...(() => { const f = flagsOf(opts.cmd); return { model: f.model, effort: f.effort, modelSrc: f.model || f.effort ? 'launch flags' : null }; })(),
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, turns: 0 },
    spent: { in: 0, cached: 0, out: 0 }, // total since spawn, not reset by clearing context
    token: crypto.randomBytes(18).toString('hex'),
    status: 'booting', activity: 'spawning', alive: true,
    buffer: '', textSinceDispatch: '', dispatchedAt: 0, awaiting: false,
    queue: [], completed: 0, stability: 100, history: (historyStore[id] || []).map(h => h.status === 'running' ? { ...h, status: 'interrupted' } : h),
    createdAt: now(), lastOutput: now(), cols: 100, rows: 30,
  };
  tokens.set(a.token, id);
  // Agents get the `team` CLI on PATH plus a per-agent token to call the server with.
  const env = { ...accounts.envFor(a.account), NIDUS_AGENT: a.name, NIDUS_AGENT_ID: id, NIDUS_URL: `http://127.0.0.1:${PORT}`, NIDUS_TOKEN: a.token, FORCE_COLOR: '1' };
  const pathKey = Object.keys(env).find(k => k.toLowerCase() === 'path') || 'PATH';
  env[pathKey] = BIN_DIR + path.delimiter + (env[pathKey] || '');
  a.pty = pty.spawn(SHELL, SHELL_ARGS, { name: 'xterm-256color', cols: a.cols, rows: a.rows, cwd, env });
  // Headless mirror of the screen: lets chains read what the agent actually rendered.
  a.screen = new HeadlessTerm({ cols: a.cols, rows: a.rows, scrollback: 3000, allowProposedApi: true });
  a.pty.onData((d) => {
    if (agents.get(id) !== a) return; // killed or replaced: a restart reuses the id
    a.screen.write(d);
    a.buffer += d; if (a.buffer.length > SCROLLBACK) a.buffer = a.buffer.slice(-SCROLLBACK);
    a.lastOutput = now();
    if (hooks.wantsOutput()) {
      a.lineBuf = (a.lineBuf || '') + stripAnsi(d);
      const lines = a.lineBuf.split('\n'); a.lineBuf = lines.pop().slice(-2000);
      const echo = (a.lastDirective || '').split('\n').map(x => x.trim()).filter(x => x.length >= 3);
      for (const line of lines) { const l = line.trim(); if (l && !PROMPT_RE.test(l) && !echo.some(e => l.includes(e))) hooks.fire('output', a, { line: l }); }
    }
    if (a.awaiting) { a.textSinceDispatch += d; if (a.textSinceDispatch.length > 60_000) a.textSinceDispatch = a.textSinceDispatch.slice(-60_000); }
    if (/error|exception|failed|denied|not recognized/i.test(stripAnsi(d))) a.stability = Math.max(0, a.stability - 4);
    for (const ws of clients) if (ws.readyState === 1 && ws.subs?.has(a.id)) ws.send(JSON.stringify({ type: 'out', id: a.id, d }));
    if (a.status !== 'working' && a.status !== 'booting') setStatus(a, 'working', a.activity === 'idle' ? 'working' : a.activity);
  });
  a.pty.onExit(({ exitCode }) => {
    a.alive = false; if (agents.get(id) !== a) return; // a late exit must not mark the replacement as exited
    setStatus(a, 'exited', `code ${exitCode}`);
    a.stability = 0; stats.failed++;
    event('alert', `${a.name}: process exited with code ${exitCode}`, a.id);
    { hooks.fire('exit', a, { exitCode, output: lastOutput(a) }); teams.onExit(a); if (a.curHist) { a.curHist.status = 'failed'; a.curHist.output = lastOutput(a, 60).slice(-6000); a.curHist.endedAt = now(); a.curHist = null; saveHistory(); } }
  });
  agents.set(id, a);
  if (a.role !== 'worker') teams.setRole(a, a.role);
  // Never fall back to another login: if the account is gone, leave the shell open and say so.
  if (a.account && !accounts.get(a.account)) event('alert', `${a.name}: Claude account "${a.account}" is not registered, so its command was not started`, a.id);
  else if (a.cmd && !a.lazy) setTimeout(() => a.alive && a.pty.write(a.cmd + '\r'), 700);
  if (a.kind === 'claude') watchTranscripts(a);
  event('info', `spawned ${a.name} [${a.dept}]${a.cmd ? ` · ${a.cmd}` : ''}`, a.id);
  saveRoster(); pushAgent(a);
  setTimeout(() => hooks.fire('spawn', a), 1000);
  return a;
}

function setStatus(a, status, activity) {
  if (a.status === status && (activity === undefined || a.activity === activity)) return;
  a.status = status; if (activity !== undefined) a.activity = activity;
  pushAgent(a);
}

function killAgent(id) {
  const a = agents.get(id); if (!a) return;
  try { a.pty.kill(); } catch {}
  if (a.watch) clearInterval(a.watch);
  if (a.transcriptFile) claimed.delete(a.transcriptFile);
  try { a.screen.dispose(); } catch {}
  tokens.delete(a.token);
  agents.delete(id);
  teams.onExit(a);
  event('warn', `killed ${a.name}`, id);
  emit({ type: 'removed', id });
  saveRoster();
}

// Send a directive to the agent's terminal right now.
// fresh: give an agent that already worked a clean context first.
function dispatch(a, text, source = 'manual', depth = 0, taskId = null, fresh = false) {
  if (!a.alive) { event('warn', `send failed: ${a.name} has exited`, a.id); return false; }
  const job = { id: uid(), text, at: now(), taskId, source, depth, fresh };
  const st = aiState(a);
  if (st !== 'ready') { // asleep, still starting, or showing a question only a person may answer
    a.queue.push(job); pushAgent(a);
    if (st === 'asleep' || st === 'down') launch(a);
    else if (st === 'dialog') event('warn', `${a.name} is waiting for you in its terminal; the message was queued`, a.id);
    return true;
  }
  if (fresh && a.status === 'idle' && a.tokens.turns > 0 && CLEAR_CMD[a.kind]) {
    a.queue.unshift({ ...job, fresh: false }); resetContext(a); setStatus(a, 'working', 'clearing context');
    return true;
  }
  a.lastText = '';
  a.dispatchedAt = now(); a.awaiting = true; a.textSinceDispatch = ''; a.lastDirective = text;
  { const b = a.screen.buffer.active; a.dispatchLine = b.baseY + b.cursorY; }
  a.lastOutput = now();
  // Multi-line text: send as bracketed paste so TUIs (claude, etc.) receive it as one message.
  if (text.includes('\n')) a.pty.write(`\x1b[200~${text}\x1b[201~`);
  else a.pty.write(text);
  setTimeout(() => a.alive && a.pty.write('\r'), 60);
  stats.dispatched++;
  setStatus(a, 'working', text.split('\n')[0].slice(0, 60));
  event('order', `[${source}] → ${a.name}: ${text.split('\n')[0].slice(0, 120)}`, a.id);
  emit({ type: 'stats', stats });
  if (a.curHist && a.curHist.status === 'running') { a.curHist.status = 'superseded'; a.curHist.endedAt = now(); }
  a.curHist = { id: uid(), t: now(), prompt: text.slice(0, 4000), source, taskId: taskId || null, status: 'running', output: '', endedAt: 0 };
  a.history.push(a.curHist); if (a.history.length > 100) a.history.shift(); saveHistory();
  teams.onDispatch(a, taskId);
  hooks.fire('prompt', a, { prompt: text }, depth);
  a.hookDepth = depth;
  return true;
}

function enqueue(a, text, taskId = null, source = null, fresh = false) {
  a.queue.push({ id: uid(), text, at: now(), taskId, source, depth: 0, fresh });
  event('info', `queued prompt for ${a.name} (queue: ${a.queue.length})`, a.id);
  pushAgent(a);
  if (a.status === 'idle') drain(a);
}
function drain(a) {
  if (!a.queue.length || !a.alive) return;
  const st = aiState(a);
  if (st === 'asleep' || st === 'down') return launch(a);
  if (st !== 'ready') return;
  const job = a.queue.shift();
  dispatch(a, job.text, job.source || (job.taskId ? 'team task' : 'queue'), job.depth || 0, job.taskId, job.fresh);
}

// ---------------------------------------------------------------- is an AI agent's tool running and able to take a message?
// Messages end with Enter, so they must never reach a trust or permission question, or a bare shell prompt.
const DIALOG_RE = /^\W*❯\s*(\d\.\s|No, exit|Yes, )|enter to (confirm|continue)/i;
function viewport(a) {
  const b = a.screen.buffer.active, out = [];
  for (let i = b.baseY; i < b.baseY + a.screen.rows; i++) out.push(b.getLine(i)?.translateToString(true) || '');
  return out;
}
function aiState(a) {
  if (a.kind === 'shell' || a.kind === 'process') return 'ready';
  if (a.asleep) return 'asleep';
  if (now() - a.launchedAt < 4000) return 'starting';
  const cur = cursorLine(a);
  if (PROMPT_RE.test(cur) && !cur.replace(PROMPT_RE, '').trim()) return 'down';
  if (a.kind !== 'claude') return 'ready';
  const rows = viewport(a);
  if (rows.some(r => DIALOG_RE.test(r))) return 'dialog';
  return rows.some(r => /^\W*❯/.test(r)) ? 'ready' : 'starting';
}
function launch(a) {
  if (a.launches >= 2) { event('alert', `${a.name}: ${a.cmd.split(' ')[0]} keeps stopping. Check its terminal, then restart it.`, a.id); return; }
  a.launches++; a.asleep = false; a.launchedAt = now(); a.contextSince = now(); a.newTranscript = true;
  setStatus(a, 'booting', 'starting');
  a.pty.write(a.cmd + '\r');
  event('info', `starting ${a.name}`, a.id);
}

// Output captured since the last dispatch, minus the echoed prompt, last ~N lines.
// Rows of the headless screen joined across soft wraps (long prompts/paths wrap onto several rows).
function screenLines(a, from = 0) {
  const b = a.screen.buffer.active, out = [];
  let start = Math.max(0, from); while (start > 0 && b.getLine(start)?.isWrapped) start--;
  for (let i = start; i < b.length; i++) {
    const ln = b.getLine(i); if (!ln) continue;
    const txt = ln.translateToString(true);
    if (ln.isWrapped && out.length) out[out.length - 1] += txt; else out.push(txt);
  }
  return out;
}
function cursorLine(a) {
  const b = a.screen.buffer.active; let i = b.baseY + b.cursorY, txt = b.getLine(i)?.translateToString(true) ?? '';
  while (i > 0 && b.getLine(i)?.isWrapped) { i--; txt = (b.getLine(i)?.translateToString(true) ?? '') + txt; }
  return txt;
}
const PROMPT_RE = /^(PS [^>]*>|[\w.@-]+[:~][^$#]*[$#]|>>)\s*/;
function lastOutput(a, lines = 40) {
  const sent = (a.lastDirective || '').split('\n').map(s => s.trim()).filter(Boolean);
  const t = screenLines(a, a.dispatchLine || 0).map(l => l.trimEnd())
    .filter(l => l.trim() && !PROMPT_RE.test(l) && !sent.includes(l.trim())); // drop shell prompts + echoed directive
  return t.slice(-lines).join('\n');
}

// ---------------------------------------------------------------- Claude transcript watcher
// Approach borrowed from pixel-agents: Claude Code writes JSONL transcripts to
// ~/.claude/projects/<mangled-cwd>/<session>.jsonl. Tailing them gives precise state
// (which tool is running, whether the turn has ended) instead of guessing from output.
function claudeProjectDir(cwd, account) {
  return path.join(accounts.configDir(account), 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
}
const claimed = new Set(); // transcripts already attached to an agent
function watchTranscripts(a) {
  const dir = claudeProjectDir(a.cwd, a.account);
  let file = null, offset = 0, partial = '';
  a.watch = setInterval(() => {
    try {
      if (a.newTranscript) { a.newTranscript = false; file = null; offset = 0; partial = ''; }
      if (!fs.existsSync(dir)) return;
      if (!file) {
        const cands = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl'))
          .map(f => { const st = fs.statSync(path.join(dir, f)); return { f: path.join(dir, f), m: st.mtimeMs, b: st.birthtimeMs || st.ctimeMs }; })
          .filter(x => x.b >= (a.contextSince || a.createdAt) - 2000 && !claimed.has(x.f)).sort((x, y) => y.m - x.m);
        if (!cands.length) return;
        file = cands[0].f; offset = 0; claimed.add(file); a.transcriptFile = file;
        event('info', `${a.name}: attached to session transcript`, a.id);
      }
      const size = fs.statSync(file).size;
      if (size <= offset) return;
      const fd = fs.openSync(file, 'r'); const buf = Buffer.alloc(size - offset);
      fs.readSync(fd, buf, 0, buf.length, offset); fs.closeSync(fd); offset = size;
      const lines = (partial + buf.toString('utf8')).split('\n'); partial = lines.pop();
      for (const line of lines) { if (line.trim()) try { onTranscript(a, JSON.parse(line)); } catch {} }
    } catch {}
  }, 800);
}
function onTranscript(a, rec) {
  const content = rec?.message?.content;
  if (rec.type === 'assistant' && rec.message) {
    const m = rec.message.model, e = rec.effort || rec.perTurnEffort;
    if ((m && m !== '<synthetic>' && m !== a.model) || (e && e !== a.effort)) { if (m && m !== '<synthetic>') a.model = m; if (e) a.effort = e; a.modelSrc = 'transcript'; pushAgent(a); }
    const u = rec.message.usage;
    if (u && rec.message.id !== a.lastMsgId) {
      a.lastMsgId = rec.message.id; const t = a.tokens;
      a.spent.in += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0); a.spent.cached += u.cache_read_input_tokens || 0; a.spent.out += u.output_tokens || 0;
      t.input += u.input_tokens || 0; t.output += u.output_tokens || 0; t.cacheRead += u.cache_read_input_tokens || 0;
      t.cacheWrite += u.cache_creation_input_tokens || 0; t.thinking += u.output_tokens_details?.thinking_tokens || 0; t.turns++;
    }
  }
  if (rec.type === 'assistant' && Array.isArray(content)) {
    const said = content.filter(c => c.type === 'text').map(c => c.text).join('\n').trim(); if (said) a.lastText = said;
    const tool = content.find(c => c.type === 'tool_use');
    if (tool) {
      const inp = tool.input || {};
      const detail = inp.command || inp.file_path || inp.pattern || inp.description || inp.url || '';
      a.transcriptState = 'tool';
      setStatus(a, 'working', `${tool.name}${detail ? ': ' + String(detail).slice(0, 50) : ''}`);
    } else if (content.some(c => c.type === 'text')) {
      a.transcriptState = rec.message.stop_reason === 'end_turn' ? 'done' : 'text';
      setStatus(a, 'working', 'responding');
    }
  } else if (rec.type === 'system' && /turn_duration|stop/.test(rec.subtype || '')) {
    a.transcriptState = 'done';
  }
}

// ---------------------------------------------------------------- idle detection loop
setInterval(() => {
  const t = now();
  for (const a of agents.values()) {
    if (!a.alive) continue;
    if (a.waiting && aiState(a) !== 'dialog') { a.waiting = false; setStatus(a, 'working', 'working'); pushAgent(a); }
    const quiet = t - a.lastOutput;
    // A queued message that couldn't be delivered when the agent went idle: try again. After /clear, Claude may redraw only
    // part of its screen, so its input line is missing from our copy; resizing makes it draw everything again.
    if (a.status === 'idle' && a.queue.length && !a.asleep && quiet >= 1500 && t - (a.retriedAt || 0) > 5000) {
      a.retriedAt = t; const st = aiState(a);
      if (st === 'ready') drain(a);
      else if (st === 'starting') { try { a.pty.resize(a.cols, a.rows - 1); a.screen.resize(a.cols, a.rows - 1); setTimeout(() => { if (a.alive) try { a.pty.resize(a.cols, a.rows); a.screen.resize(a.cols, a.rows); } catch {} }, 300); } catch {} }
      continue;
    }
    let quietEnough = quiet >= a.quietMs || (a.transcriptState === 'done' && quiet >= 1200);
    // Plain shells: a task is only done once the prompt is back on the cursor line
    // (so a silent `Start-Sleep 60` or long build still counts as running).
    if (quietEnough && a.awaiting && (a.kind === 'shell' || a.kind === 'process')) {
      const cur = cursorLine(a);
      if (!(PROMPT_RE.test(cur) && !cur.replace(PROMPT_RE, '').trim())) quietEnough = false;
    }
    if ((a.status === 'working' || a.status === 'booting') && quietEnough) {
      const st = aiState(a);
      if (st === 'dialog') {
        if (!a.waiting) { a.waiting = true; setStatus(a, 'working', 'waiting for you'); pushAgent(a); event('alert', `${a.name} is waiting for your answer in its terminal`, a.id); teams.onWaiting(a); }
        continue;
      }
      if (st === 'starting' && t - a.launchedAt < 60_000) continue;
      if (st === 'ready') a.launches = 0;
      if (st === 'down') {
        a.asleep = true; event('alert', `${a.name}: ${a.cmd.split(' ')[0]} is not running`, a.id);
        if (a.awaiting) { a.awaiting = false; teams.onExit(a); if (a.curHist) { a.curHist.status = 'failed'; a.curHist.endedAt = t; a.curHist = null; saveHistory(); } }
      }
      const wasTask = a.awaiting;
      if (a.awaiting) { a.awaiting = false; a.completed++; stats.completed++; a.stability = Math.min(100, a.stability + 6); }
      a.transcriptState = null;
      setStatus(a, 'idle', a.asleep ? 'asleep' : 'idle');
      if (wasTask) { event('done', `${a.name}: task complete`, a.id); emit({ type: 'stats', stats }); hooks.fire('done', a, { prompt: a.lastDirective, output: lastOutput(a) }, a.hookDepth || 0); teams.onDone(a, a.lastText || lastOutput(a)); if (a.curHist) { a.curHist.model = a.model || null; a.curHist.effort = a.effort || null; a.curHist.status = 'done'; a.curHist.output = (a.lastText || lastOutput(a, 60)).slice(-6000); a.curHist.endedAt = now(); a.curHist = null; saveHistory(); } }
      onAgentIdle(a);
    }
  }
}, 400);

function onAgentIdle(a) {
  for (const p of pipelines.values()) if (p.running && p.waitingOn === a.id) advancePipeline(p);
  drain(a);
  teams.onIdle(a);
}

// ---------------------------------------------------------------- pipelines ("Directive chains")
// steps: [{ agentId, text }]; text may contain {{prev}} = last output of the previous step.
function startPipeline(spec) {
  const p = { id: uid(), name: spec.name || 'pipeline', steps: spec.steps || [], index: -1, running: true, waitingOn: null, outputs: [], startedAt: now() };
  if (!p.steps.length) return;
  pipelines.set(p.id, p);
  event('order', `pipeline ${p.name} started (${p.steps.length} steps)`);
  advancePipeline(p);
}
function advancePipeline(p) {
  if (p.index >= 0) {
    const prevAgent = agents.get(p.steps[p.index].agentId);
    p.outputs[p.index] = prevAgent ? lastOutput(prevAgent) : '';
  }
  p.index++;
  if (p.index >= p.steps.length) {
    p.running = false; p.waitingOn = null;
    event('done', `pipeline ${p.name} complete`);
    hooks.fire('pipeline_done', null, { pipeline: p.name, output: p.outputs[p.outputs.length - 1] || '' });
    emit({ type: 'pipeline', pipeline: pubPipe(p) }); return;
  }
  const step = p.steps[p.index];
  const a = agents.get(step.agentId);
  if (!a || !a.alive) { p.running = false; event('alert', `pipeline ${p.name} aborted: step ${p.index + 1} agent unavailable`); emit({ type: 'pipeline', pipeline: pubPipe(p) }); return; }
  const prev = p.index > 0 ? p.outputs[p.index - 1] : '';
  const text = step.text.replace(/\{\{prev\}\}/g, prev);
  p.waitingOn = a.id;
  const go = () => dispatch(a, text, `pipeline ${p.name} step ${p.index + 1}/${p.steps.length}`);
  // Wait for the agent to be idle before handing it the stage.
  if (a.status === 'idle') go();
  else { const iv = setInterval(() => { if (!p.running) return clearInterval(iv); if (a.status === 'idle') { clearInterval(iv); go(); } }, 500); }
  emit({ type: 'pipeline', pipeline: pubPipe(p) });
}
const pubPipe = (p) => ({ id: p.id, name: p.name, index: p.index, total: p.steps.length, running: p.running, steps: p.steps.map(s => ({ agentId: s.agentId, text: s.text.slice(0, 80) })) });

// ---------------------------------------------------------------- hooks
function interruptAgent(t) { if (t.alive) { t.pty.write('\x1b'); t.pty.write('\x03'); event('warn', `SIGINT → ${t.name}`, t.id); } }
function restartAgent(a, changes = {}) {
  historyStore[a.id] = a.history.slice(-100); // saveHistory is debounced, so keep the latest entries across the respawn
  const o = { account: a.account, temp: a.temp, lazy: a.lazy, id: a.id, name: a.name, dept: a.dept, grade: a.grade, cmd: a.cmd, cwd: a.cwd, quietMs: a.quietMs, portrait: a.portrait, pfx: a.pfx, pfy: a.pfy, pzoom: a.pzoom, color: a.color, project: a.projectOverride || '', role: a.role, ...changes };
  killAgent(a.id); return createAgent(o);
}
// Start a fresh context without restarting the process. Claude keeps its launch flags and system prompt.
const CLEAR_CMD = { claude: '/clear', copilot: '/clear', gemini: '/clear', aider: '/clear', codex: '/new', shell: 'cls', process: 'cls' };
function clearContext(a) {
  if (!a.alive) return `${a.name} has exited. Restart it instead.`;
  if (a.status !== 'idle') return `${a.name} is busy. Interrupt it or wait until it is idle, then clear.`;
  if (a.asleep) return ''; // nothing running, nothing to clear
  if (!CLEAR_CMD[a.kind]) return `Clearing context isn't supported for ${a.kind}.`;
  if (aiState(a) !== 'ready') return `${a.name} isn't ready. Check its terminal.`;
  resetContext(a); pushAgent(a);
  return '';
}
function resetContext(a) {
  const cmd = CLEAR_CMD[a.kind];
  a.contextSince = now(); a.newTranscript = true; a.lastDirective = ''; a.dispatchLine = 0;
  a.tokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, thinking: 0, turns: 0 };
  a.buffer = ''; a.screen.clear();
  a.pty.write(cmd); setTimeout(() => a.alive && a.pty.write('\r'), 60);
  event('info', `${a.name}: context cleared`, a.id);
}
// Dropping an agent on a workspace: AI agents in a git project get their own worktree.
function assignWorkspace(a, workspace) {
  try {
    const root = projects.checkDir(workspace);
    const ai = a.kind !== 'shell' && a.kind !== 'process' && a.role !== 'secretary';
    return moveAgent(a, ai ? projects.placeFor(root, a.name, a.role === 'manager') : root);
  } catch (e) { return String(e.stderr || e.message).trim(); }
}
// Reassign an agent to another folder. A process can't be moved, so it is respawned there under the same id.
// Returns an error message, or '' on success.
function moveAgent(a, input) {
  let dir = String(input || '').trim().replace(/^"(.*)"$/, '$1').replace(/^~(?=$|[\\/])/, () => os.homedir());
  if (!dir) return 'Enter a folder.';
  if (!path.isAbsolute(dir)) return 'Enter the full path to the folder.';
  dir = path.resolve(dir);
  try { if (!fs.statSync(dir).isDirectory()) return 'That path is a file, not a folder.'; } catch { return 'That folder does not exist.'; }
  if (dir === path.resolve(a.cwd)) return `${a.name} is already in that folder.`;
  const b = restartAgent(a, { cwd: dir, project: '' }); // drop any custom project label: it named the old project
  event('info', `${b.name} moved to ${b.project} (${dir})`, b.id);
  return '';
}
const accounts = createAccounts({ file: path.join(__dirname, 'accounts.json'), root: path.join(os.homedir(), '.claude-accounts'), agents, createAgent: (o) => createAgent(o), killAgent: (id) => killAgent(id), event: (...x) => event(...x), emit: (m) => emit(m) });
const projects = createProjects({ file: path.join(__dirname, 'workspaces.json'), emit: (m) => emit(m), baseDir: __dirname, agents, createAgent: (o) => createAgent(o), setMeta: (t, m) => teams.setMeta(t, m), getMeta: (t) => teams.meta()[t], event: (...x) => event(...x) });
const hooks = require('./hooks')({
  file: path.join(__dirname, 'hooks.json'), isWin, agents,
  resolveTargets: (t) => resolveTargets(t), dispatch: (a, text, src, depth) => dispatch(a, text, src, depth),
  interrupt: interruptAgent, restart: restartAgent, event: (...x) => event(...x), emit: (m) => emit(m), lastOutput: (a) => lastOutput(a),
});

// ---------------------------------------------------------------- teams
const teams = require('./teams')({
  agents, dispatch: (...x) => dispatch(...x), enqueue: (...x) => enqueue(...x), lastOutput: (a) => lastOutput(a),
  event: (...x) => event(...x), emit: (m) => emit(m), pushAgent: (a) => pushAgent(a),
  notifyHuman: (a, text) => hooks.fire('notify', a, { output: text }),
  stateFile: path.join(__dirname, 'teams-state.json'), reportsDir: path.join(__dirname, 'reports'),
});

// ---------------------------------------------------------------- http + ws
const app = express();
// Only this page may talk to the server: reject other Host headers (DNS rebinding) and
// cross-site Origins (any website could otherwise open ws://localhost and run commands).
const allowedHost = (h) => new RegExp(`^(localhost|127\\.0\\.0\\.1|\\[::1\\]):${PORT}$`, 'i').test(h || '');
const allowedOrigin = (o) => !o || new RegExp(`^https?://(localhost|127\\.0\\.0\\.1|\\[::1\\]):${PORT}$`, 'i').test(o);
app.use((req, res, next) => (allowedHost(req.headers.host) && allowedOrigin(req.headers.origin)) ? next() : res.status(403).send('forbidden'));
app.post('/api/team/:cmd', express.json({ limit: '2mb' }), async (req, res) => {
  const a = agents.get(tokens.get(String(req.headers['x-nidus-token'] || '')));
  if (!a) return res.status(401).json({ error: 'invalid agent token' });
  try { res.json(await teams.api(a, req.params.cmd, req.body || {})); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/spec', express.raw({ type: () => true, limit: '30mb' }), (req, res) => {
  try { res.json({ file: projects.addSpec(String(req.query.team || ''), String(req.query.name || ''), req.body) }); } catch (e) { res.status(400).json({ error: e.message }); }
});
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor/xterm', express.static(path.join(__dirname, 'node_modules/@xterm/xterm')));
app.use('/vendor/font', express.static(path.join(__dirname, 'node_modules/@fontsource/jetbrains-mono')));
// ---- portraits: user-supplied images in public/portraits
const PORTRAITS = path.join(__dirname, 'public', 'portraits');
fs.mkdirSync(PORTRAITS, { recursive: true });
const IMG_RE = /\.(png|jpe?g|webp|gif|avif)$/i;
app.get('/api/portraits', (req, res) => res.json(fs.readdirSync(PORTRAITS).filter(f => IMG_RE.test(f)).sort()));
app.post('/api/portraits', express.raw({ type: 'image/*', limit: '20mb' }), (req, res) => {
  let name = path.basename(String(req.query.name || 'portrait.png')).replace(/[^\w.\- ]/g, '_');
  if (!IMG_RE.test(name)) name += '.png';
  if (!req.body?.length) return res.status(400).json({ error: 'empty' });
  let out = name, i = 1;
  while (fs.existsSync(path.join(PORTRAITS, out))) out = name.replace(/(\.\w+)$/, `-${i++}$1`);
  fs.writeFileSync(path.join(PORTRAITS, out), req.body);
  res.json({ file: out });
});
// ---- project info: folder, git branch, MCP servers, dependencies (read-only, no secrets)
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const readText = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
function describeMcp(name, cfg, scope) {
  // Only the transport and the program/host are exposed; env, headers and args that may hold tokens are not.
  const type = cfg.type || (cfg.url ? 'http' : 'stdio');
  let detail = '';
  if (cfg.url) { try { detail = new URL(cfg.url).host; } catch { detail = 'url'; } }
  else if (cfg.command) { detail = path.basename(String(cfg.command)); const pkg = (cfg.args || []).find(a => /^@?[\w.-]+(\/[\w.-]+)?(@[\w.^~-]+)?$/.test(a) && !/^-/.test(a)); if (pkg && ['npx', 'npx.cmd', 'uvx', 'bunx', 'pnpm', 'dlx'].includes(detail)) detail += ' ' + pkg; }
  return { name, scope, type, detail };
}
function mcpFor(root) {
  const out = [];
  const proj = readJson(path.join(root, '.mcp.json'));
  for (const [n, c] of Object.entries(proj?.mcpServers || {})) out.push(describeMcp(n, c, 'project'));
  const user = readJson(path.join(os.homedir(), '.claude.json'));
  if (user) {
    const key = Object.keys(user.projects || {}).find(k => path.resolve(k).toLowerCase() === path.resolve(root).toLowerCase());
    for (const [n, c] of Object.entries((key && user.projects[key].mcpServers) || {})) out.push(describeMcp(n, c, 'local'));
    for (const [n, c] of Object.entries(user.mcpServers || {})) out.push(describeMcp(n, c, 'user'));
  }
  return out;
}
function depsFor(root) {
  const deps = [];
  const pkg = readJson(path.join(root, 'package.json'));
  if (pkg) deps.push({ manager: 'npm', file: 'package.json', items: [...Object.entries(pkg.dependencies || {}).map(([n, v]) => ({ n, v })), ...Object.entries(pkg.devDependencies || {}).map(([n, v]) => ({ n, v, dev: true }))] });
  const req = readText(path.join(root, 'requirements.txt'));
  if (req) deps.push({ manager: 'pip', file: 'requirements.txt', items: req.split(/\r?\n/).map(l => l.replace(/#.*/, '').trim()).filter(l => l && !l.startsWith('-')).map(l => { const m = l.match(/^([\w.\-\[\]]+)\s*(.*)$/); return { n: m ? m[1] : l, v: m ? m[2] : '' }; }) });
  const py = readText(path.join(root, 'pyproject.toml'));
  if (py) { const m = py.match(/dependencies\s*=\s*\[([\s\S]*?)\]/); if (m) deps.push({ manager: 'python', file: 'pyproject.toml', items: [...m[1].matchAll(/["']([^"']+)["']/g)].map(x => { const mm = x[1].match(/^([\w.\-\[\]]+)\s*(.*)$/); return { n: mm ? mm[1] : x[1], v: mm ? mm[2] : '' }; }) }); }
  const cargo = readText(path.join(root, 'Cargo.toml'));
  if (cargo) { const sec = cargo.match(/\[dependencies\]([\s\S]*?)(\n\[|$)/); if (sec) deps.push({ manager: 'cargo', file: 'Cargo.toml', items: sec[1].split(/\r?\n/).map(l => l.match(/^\s*([\w-]+)\s*=\s*(.*)$/)).filter(Boolean).map(m => ({ n: m[1], v: m[2].replace(/["{}]/g, '').slice(0, 30) })) }); }
  const gomod = readText(path.join(root, 'go.mod'));
  if (gomod) deps.push({ manager: 'go', file: 'go.mod', items: [...gomod.matchAll(/^\s*(?:require\s+)?([\w./-]+\.[\w./-]+)\s+(v[\w.+-]+)/gm)].map(m => ({ n: m[1], v: m[2] })) });
  return deps;
}
function claudeHooksFor(root) {
  const out = [];
  const files = [['project', path.join(root, '.claude', 'settings.json')], ['local', path.join(root, '.claude', 'settings.local.json')], ['user', path.join(os.homedir(), '.claude', 'settings.json')]];
  for (const [scope, f] of files) {
    const cfg = readJson(f); if (!cfg?.hooks) continue;
    for (const [evt, groups] of Object.entries(cfg.hooks)) for (const g of (Array.isArray(groups) ? groups : [])) for (const h of (g.hooks || []))
      out.push({ scope, event: evt, matcher: g.matcher || '*', type: h.type || 'command', command: String(h.command || h.prompt || '').slice(0, 200) });
  }
  return out;
}
function gitBranch(root) { const h = readText(path.join(root, '.git', 'HEAD')).trim(); return h.startsWith('ref:') ? h.split('/').slice(2).join('/') : (h ? h.slice(0, 7) : ''); }
function projectInfo() {
  const by = new Map(projects.list().map(w => [w.key, { key: w.key, name: w.name, root: w.path, agents: [], saved: true }]));
  for (const a of agents.values()) {
    const key = publicAgent(a).roomKey;
    if (!by.has(key)) by.set(key, { key, name: a.project, root: a.projectRoot || a.cwd, agents: [] });
    by.get(key).agents.push(a.id);
  }
  return [...by.values()].map(p => ({
    ...p, branch: gitBranch(p.root), mcp: mcpFor(p.root), deps: depsFor(p.root), claudeHooks: claudeHooksFor(p.root),
    files: ['CLAUDE.md', 'AGENTS.md', '.mcp.json', '.claude'].filter(f => fs.existsSync(path.join(p.root, f))),
  }));
}
app.get('/api/projects', (req, res) => res.json(projectInfo()));
app.use('/vendor/fit', express.static(path.join(__dirname, 'node_modules/@xterm/addon-fit')));
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws', verifyClient: ({ req }) => allowedHost(req.headers.host) && allowedOrigin(req.headers.origin) && !!req.headers.origin });

const notice = (ws, title, text) => ws.send(JSON.stringify({ type: 'notice', title, text }));
wss.on('connection', (ws) => {
  ws.subs = new Set();
  clients.add(ws);
  ws.send(JSON.stringify({
    type: 'hello', agents: [...agents.values()].map(publicAgent), log, stats,
    hooks: hooks.list(), hookRuns: hooks.runs(), hookEvents: hooks.EVENTS,
    runs: teams.runs(), reports: teams.reports(), teamMeta: teams.meta(), questions: teams.questions(), workspaces: projects.list(), projectsHome: projects.home, accounts: accounts.list(), tools: accounts.tools(),
    pipelines: [...pipelines.values()].map(pubPipe), departments: DEPARTMENTS, grades: GRADES,
    defaults: { cwd: process.cwd(), shell: SHELL, host: os.hostname() },
  }));
  ws.on('close', () => clients.delete(ws));
  ws.on('message', (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const a = m.id ? agents.get(m.id) : null;
    switch (m.type) {
      case 'spawn': createAgent(m.opts); break;
      case 'kill': killAgent(m.id); break;
      case 'restart': if (a) restartAgent(a); break;
      case 'move': if (a) { const error = moveAgent(a, m.cwd); ws.send(JSON.stringify({ type: 'moveResult', id: m.id, cwd: m.cwd, error })); } break;
      case 'createSecretary': try { projects.createSecretary(m.account); } catch (e) { notice(ws, 'secretary not created', e.message); } break;
      case 'buildTeam': { let error = ''; try { projects.buildTeam(m); } catch (e) { error = String(e.stderr || e.message).trim(); } ws.send(JSON.stringify({ type: 'teamBuilt', team: m.team, error })); break; }
      case 'answer': try { teams.answer(null, m.qid, m.text); } catch (e) { notice(ws, 'answer not sent', e.message); } break;
      case 'accountsRefresh': accounts.refreshAll(); break;
      case 'accountAdd': { let error = '', account = ''; try { account = accounts.add(m.name); } catch (e) { error = e.message; } ws.send(JSON.stringify({ type: 'accountResult', name: m.name, account, error })); break; }
      case 'accountLogin': try { ws.send(JSON.stringify({ type: 'accountLogin', agent: accounts.login(m.account, !!m.api) })); } catch (e) { notice(ws, 'could not sign in', e.message); } break;
      case 'accountLogout': accounts.logout(m.account).catch(e => notice(ws, 'not signed out', e.message)); break;
      case 'accountRemove': try { accounts.remove(m.account); } catch (e) { notice(ws, 'account not removed', e.message); } break;
      case 'setAccount': if (a && (m.account === '' || accounts.get(m.account)) && m.account !== a.account) { const b = restartAgent(a, { account: m.account }); event('info', `${b.name} now uses Claude account ${m.account || 'default'}`, b.id); } break;
      case 'assignWorkspace': if (a) { const error = assignWorkspace(a, m.workspace); if (error) notice(ws, 'agent not moved', error); } break;
      case 'clearContext': { const errs = resolveTargets(m.target).map(clearContext).filter(Boolean); if (errs.length) notice(ws, 'context not cleared', errs.join(' ')); break; }
      case 'workspaceAdd': { let error = ''; try { projects.add(m.path); } catch (e) { error = e.message; } ws.send(JSON.stringify({ type: 'workspaceResult', path: m.path, error })); break; }
      case 'workspaceRemove': projects.remove(String(m.path || '')); break;
      case 'teamMeta': teams.setMeta(String(m.team || ''), { specialty: m.specialty }); break;
      case 'subscribe': if (a) { ws.subs.add(a.id); ws.send(JSON.stringify({ type: 'replay', id: a.id, d: a.buffer })); } break;
      case 'unsubscribe': ws.subs.delete(m.id); break;
      case 'input': if (a?.alive) a.pty.write(m.d); break;
      case 'resize': if (a?.alive && m.cols > 1 && m.rows > 1) { try { a.pty.resize(m.cols, m.rows); a.screen.resize(m.cols, m.rows); a.cols = m.cols; a.rows = m.rows; } catch {} } break;
      case 'dispatch': {
        const targets = resolveTargets(m.target);
        for (const t of targets) (m.mode === 'queue' ? enqueue(t, m.text) : dispatch(t, m.text, m.target.startsWith('dept:') ? 'team' : m.target.startsWith('project:') ? 'project' : m.target === 'all' ? 'broadcast' : 'direct'));
        break;
      }
      case 'interrupt': resolveTargets(m.target).forEach(interruptAgent); break;
      case 'clearQueue': if (a) { a.queue = []; pushAgent(a); } break;
      case 'pipeline': startPipeline(m.spec); break;
      case 'haltPipeline': { const p = pipelines.get(m.pid); if (p) { p.running = false; event('warn', `pipeline ${p.name} cancelled`); emit({ type: 'pipeline', pipeline: pubPipe(p) }); } break; }
      case 'hookSave': { const h = hooks.upsert(m.hook || {}); emit({ type: 'hooks', hooks: hooks.list() }); ws.send(JSON.stringify({ type: 'hookSaved', id: h.id })); break; }
      case 'profile': if (a) ws.send(JSON.stringify({ type: 'profile', id: a.id,
          info: { ...publicAgent(a), kind: a.kind, uptimeMs: now() - a.createdAt, dispatched: a.history.length, failed: a.history.filter(h => h.status === 'failed').length, transcript: a.kind === 'claude' },
          history: a.history.slice(-100), log: log.filter(e => e.agentId === a.id).slice(-150), current: a.curHist ? { ...a.curHist, output: lastOutput(a, 30) } : null })); break;
      case 'teamGoal': teams.startGoal(String(m.team || ''), m.text, m.mode); break;
      case 'setRole': if (a) { teams.setRole(a, m.role); saveRoster(); pushAgent(a); event('info', `${a.name} is now ${a.role} of team ${a.dept}`, a.id); } break;
      case 'brief': if (!teams.brief('requested by you')) ws.send(JSON.stringify({ type: 'log', entry: { t: now(), level: 'warn', text: 'no secretary: set one in the teams panel', agentId: null } })); break;
      case 'cancelRun': teams.cancel(m.rid); break;
      case 'hookDelete': hooks.remove(m.hid); emit({ type: 'hooks', hooks: hooks.list() }); break;
      case 'hookTest': hooks.test(m.hid, m.id ? agents.get(m.id) : [...agents.values()][0]); break;
      case 'update': if (a) {
        // Changing team: a team has one manager, so an incoming one steps down rather than replacing it.
        if (m.patch?.dept && m.patch.dept !== a.dept && a.role === 'manager' && [...agents.values()].some(o => o.role === 'manager' && o.dept === m.patch.dept)) a.role = 'worker';
        for (const k of ['name', 'dept', 'grade', 'quietMs', 'portrait', 'pfx', 'pfy', 'pzoom', 'color']) if (m.patch?.[k] !== undefined) a[k] = k === 'name' ? String(m.patch[k]).slice(0, 24) : m.patch[k];
        if (m.patch?.project !== undefined) { a.projectOverride = String(m.patch.project).trim(); a.project = a.projectOverride || projectOf(a.cwd); } saveRoster(); pushAgent(a); } break;
    }
  });
});

function resolveTargets(target = '') {
  if (target === 'all') return [...agents.values()];
  if (target === 'idle') return [...agents.values()].filter(a => a.status === 'idle');
  if (target.startsWith('project:')) return [...agents.values()].filter(a => a.project === target.slice(8));
  if (target.startsWith('dept:')) return [...agents.values()].filter(a => a.dept === target.slice(5));
  const a = agents.get(target); return a ? [a] : [];
}

// restore roster from last run
for (const r of store.load(ROSTER_FILE, [])) {
  // Team members saved before auto mode became the default start in it from now on; the secretary doesn't.
  if (r.role !== 'secretary' && /^claude .*--settings "[^"]*[\\/]crew[\\/]/.test(r.cmd || '')) r.cmd = r.cmd.replace(/--permission-mode acceptEdits$/, '--permission-mode auto');
  try { createAgent(r); } catch (e) { store.damaged.push(`agent ${r.name} could not be restored: ${e.message}`); }
}
restoring = false;

accounts.refreshAll();
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  agent console online → http://localhost:${PORT}\n`);
  event('info', 'server listening on :' + PORT);
  for (const d of store.damaged) event('alert', d);
});

const shutdown = () => { for (const a of agents.values()) try { a.pty.kill(); } catch {} process.exit(0); };
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
