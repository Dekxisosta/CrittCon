// Teams: a team is a group of agents (agent.dept). Roles: worker (default), manager (≤1 per team), secretary (global).
// A goal sent to a team with a manager becomes a "run": the manager gets a brief and delegates through the
// `team` CLI (bin/team.js → /api/team/*). Teams without a manager get the goal broadcast or sent to the first idle member.
// The secretary turns run activity into high-level reports.
'use strict';
const fs = require('fs');
const store = require('./store');
const path = require('path');
const crypto = require('crypto');

const ROLES = ['worker', 'manager', 'secretary'];
// blocked: the worker asked a question and is waiting for the answer
const isOpen = (t) => t.status === 'running' || t.status === 'queued' || t.status === 'blocked';
// "ui" and "alpha-ui" both name alpha's ui
const isNamed = (a, name, team) => { const n = String(name || '').toLowerCase(), full = a.name.toLowerCase(); return n === full || (!!team && `${team.toLowerCase()}-${n}` === full); };
const clip = (s, n) => { s = String(s || ''); return s.length > n ? s.slice(0, n) + '…' : s; };

module.exports = function createTeams(ctx) {
  // ctx: { agents, dispatch(a, text, src, depth, taskId), enqueue(a, text, taskId), lastOutput(a), event, emit, stateFile, reportsDir }
  const uid = () => crypto.randomBytes(4).toString('hex');
  let state = { runs: [], reports: [], lastBriefAt: 0, meta: {}, questions: [] }; // meta: team -> { specialty, root, crew, specDir, spec }
  state = { ...state, ...store.load(ctx.stateFile, {}) };
  for (const r of state.runs) if (r.status === 'running') { r.status = 'interrupted'; for (const t of r.tasks) if (isOpen(t)) t.status = 'interrupted'; }
  fs.mkdirSync(ctx.reportsDir, { recursive: true });
  let saveT = null;
  const save = () => { clearTimeout(saveT); saveT = setTimeout(() => store.save(ctx.stateFile, { ...state, runs: state.runs.slice(-100), reports: state.reports.slice(-100), questions: state.questions.slice(-200) }), 300); };
  const pushRun = (r) => { ctx.emit({ type: 'run', run: r }); save(); };
  const waiters = new Set(), waiting = new Map(); // waiting: manager id -> calls blocked in `team wait`
  const wake = () => { for (const w of [...waiters]) w(); };

  const all = () => [...ctx.agents.values()];
  // Plain shells would execute a multi-line brief line by line, so they only get a one-line comment.
  const isShell = (a) => a.kind === 'shell' || a.kind === 'process';
  const managerOf = (team) => all().find(a => a.role === 'manager' && a.dept === team) || null;
  const secretary = () => all().find(a => a.role === 'secretary') || null;
  const membersOf = (team) => all().filter(a => a.dept === team && a.role !== 'manager' && a.role !== 'secretary');
  const runById = (id) => state.runs.find(r => r.id === id);
  const taskById = (id) => { for (const r of state.runs) { const t = r.tasks.find(x => x.id === id); if (t) return [r, t]; } return [null, null]; };
  const activeRunFor = (m) => state.runs.slice().reverse().find(r => r.managerId === m.id && r.status === 'running');

  // ------------------------------------------------------------ roles
  function setRole(a, role) {
    if (!ROLES.includes(role)) role = 'worker';
    if (role === 'manager') for (const o of all()) if (o !== a && o.role === 'manager' && o.dept === a.dept) { o.role = 'worker'; ctx.pushAgent(o); }
    if (role === 'secretary') for (const o of all()) if (o !== a && o.role === 'secretary') { o.role = 'worker'; ctx.pushAgent(o); }
    a.role = role;
  }

  function setMeta(team, patch) {
    if (!team) return;
    const m = { ...state.meta[team], ...patch }; m.specialty = String(m.specialty || '').trim().slice(0, 120);
    state.meta[team] = m;
    ctx.emit({ type: 'teamMeta', teamMeta: state.meta }); save();
  }

  // ------------------------------------------------------------ questions: worker → manager → secretary → you
  function superior(a) {
    const ok = (x) => x && x !== a && x.alive ? x : null;
    if (a.role === 'secretary') return null;
    return (a.role === 'worker' && ok(managerOf(a.dept))) || ok(secretary());
  }
  const pushQ = () => { ctx.emit({ type: 'questions', questions: questions() }); save(); };
  const questions = () => state.questions.filter(q => q.status === 'open' || Date.now() - (q.answeredAt || 0) < 24 * 3600_000).slice(-60);
  const openFor = (id) => state.questions.filter(q => q.status === 'open' && q.toId === id);
  // A plain shell would run the text as commands, so it only gets a one-line comment.
  const deliver = (a, text, source, taskId = null) => { text = isShell(a) ? '# ' + text.replace(/\s+/g, ' ') : text; if (a.status === 'idle' && !a.queue.length) ctx.dispatch(a, text, source, 0, taskId); else ctx.enqueue(a, text, taskId, source); };
  function ask(a, text, forId) {
    text = String(text || '').trim().slice(0, 4000); if (!text) throw new Error('empty question');
    const parent = forId ? state.questions.find(q => q.id === forId) : null;
    if (forId && (!parent || parent.status !== 'open' || parent.toId !== a.id)) throw new Error(`question ${forId} is not open for you`);
    const to = superior(a);
    const q = { id: uid(), t: Date.now(), from: a.name, fromId: a.id, team: a.dept, to: to?.name || 'you', toId: to?.id || null, text, taskId: a.currentTask || null, parent: parent?.id || null, status: 'open', answer: '' };
    state.questions.push(q);
    ctx.event(to ? 'order' : 'alert', `${a.name} asks ${q.to}: ${clip(text, 120)}`, a.id);
    pushQ();
    if (!to) { if (a.role === 'secretary') ctx.notifyHuman(a, `Question from team ${parent?.team || a.dept}: ${text}`); }
    else if (waiting.get(to.id)) wake();               // their `team wait` returns now and shows it
    else deliver(to, questionText(q), `question from ${a.name}`);
    return q;
  }
  // A question that was passed up is settled too once the original has its answer, even if you gave it in the secretary's terminal.
  function closePassedOn() {
    for (let again = true; again;) {
      again = false;
      for (const q of state.questions) {
        const p = q.status === 'open' && q.parent && state.questions.find(x => x.id === q.parent);
        if (p && p.status === 'answered') { Object.assign(q, { status: 'answered', answer: p.answer, answeredBy: p.answeredBy, answeredAt: p.answeredAt }); again = true; }
      }
    }
  }
  closePassedOn();
  const questionText = (q) => `Question ${q.id} from ${q.from}: ${q.text}\nAnswer with: team answer ${q.id} '<answer>'. If you can't decide it, pass it up: team ask --for ${q.id} '<question>'.`;
  // by: the agent answering, or null for the person at the console. An answer also settles the questions it was asked for.
  function answer(by, id, text) {
    text = String(text || '').trim().slice(0, 8000); if (!text) throw new Error('empty answer');
    let q = state.questions.find(x => x.id === id);
    if (!q || q.status !== 'open') throw new Error(`no open question ${id}`);
    if ((by?.id || null) !== q.toId) throw new Error(`question ${id} is for ${q.to}`);
    const who = by?.name || 'the human'; let last = q;
    for (; q && q.status === 'open'; q = state.questions.find(x => x.id === q.parent)) { q.status = 'answered'; q.answer = text; q.answeredBy = who; q.answeredAt = Date.now(); last = q; }
    closePassedOn();
    const asker = ctx.agents.get(last.fromId);
    ctx.event('info', `${who} answered ${last.from}: ${clip(text, 120)}`, last.fromId);
    pushQ();
    if (!asker?.alive) throw new Error(`${last.from} is no longer running, so the answer could not be delivered`);
    const [run, t] = last.taskId ? taskById(last.taskId) : [null, null];
    deliver(asker, `Answer from ${who} to your question "${clip(last.text, 600)}": ${text}\nContinue your task.`, `answer from ${who}`, t && run.status === 'running' && isOpen(t) ? t.id : null);
    return last;
  }
  // Agents stuck at a trust or permission question: tell the secretary once, for all of them together.
  let stuck = new Set(), stuckT = null;
  function onWaiting(a) {
    stuck.add(a.name); if (stuckT) return;
    stuckT = setTimeout(() => {
      const names = [...stuck].filter(n => all().some(x => x.name === n && x.waiting)), s = secretary(); stuck = new Set(); stuckT = null;
      if (!names.length || !s) return;
      ctx.notifyHuman(s, `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} waiting for your approval in the console.`);
    }, 20_000);
  }

  // ------------------------------------------------------------ goals → runs
  function managerBrief(run, m) {
    const meta = state.meta[run.team];
    if (meta?.crew) return `New goal for team ${run.team} (run ${run.id}): ${run.goal}\nSpec files in ${meta.specDir}: ${(meta.spec || []).join(', ') || 'none yet, so ask for the spec before planning'}`; // the rest is in its role instructions
    const team = membersOf(run.team);
    const roster = team.length ? team.map(w => `  - ${w.name}: ${w.cmd || 'shell'} in ${w.cwd} (${w.status === 'working' ? 'busy' : w.status})`).join('\n') : '  (no members yet)';
    return [
      `You are ${m.name}, the manager of team "${run.team}". Run id: ${run.id}.`,
      `GOAL: ${run.goal}`,
      ``,
      `Your team:`, roster,
      ``,
      `Don't do the work yourself. Break the goal into concrete tasks and delegate them with the \`team\` command in your shell:`,
      `  team members                      list members and what they're doing`,
      `  team assign <name> "<task>"       give a member a task (prints a task id); include all context they need, they can't see this message`,
      `  team wait                          wait for your open tasks and print their results (returns after ~100s; run it again if tasks are still running)`,
      `  team output <name>                 show a member's latest output`,
      `  team report "<note>"               record a progress note for the secretary`,
      `  team done "<summary>"              finish the run with a summary of what was achieved`,
      `Run independent tasks in parallel, check the results, assign follow-ups if needed, then call \`team done\`.`,
    ].join('\n');
  }

  function startGoal(teamName, goal, mode = 'broadcast') {
    goal = String(goal || '').trim(); if (!goal) return null;
    const m = managerOf(teamName);
    const run = { id: uid(), team: teamName, goal, managerId: m?.id || null, manager: m?.name || null, mode: m ? 'manager' : mode, status: 'running', startedAt: Date.now(), tasks: [], notes: [], summary: '' };
    state.runs.push(run);
    if (m) {
      if (!m.alive) { run.status = 'failed'; run.summary = `manager ${m.name} is not running`; pushRun(run); return run; }
      ctx.event('order', `team ${teamName}: goal handed to manager ${m.name}`, m.id);
      if (isShell(m)) { ctx.dispatch(m, `# team goal (run ${run.id}): ${goal.replace(/\s+/g, ' ').slice(0, 300)}  -- delegate with: team assign <name> "<task>"`, `team ${teamName}`, 0); ctx.event('warn', `${m.name} is a plain shell, so it got the goal as a comment. Use an AI CLI (e.g. claude) as manager to delegate automatically.`, m.id); }
      else ctx.dispatch(m, managerBrief(run, m), `team ${teamName}`, 0, null, !!state.meta[teamName]?.crew);   // crews keep their state in files, so each goal starts with a clear memory
    } else {
      const members = membersOf(teamName).filter(a => a.alive);
      if (!members.length) { run.status = 'failed'; run.summary = 'team has no running members'; pushRun(run); return run; }
      const targets = mode === 'first-idle' ? [members.find(a => a.status === 'idle') || members[0]] : members;
      ctx.event('order', `team ${teamName} (no manager): goal ${mode === 'first-idle' ? 'sent to ' + targets[0].name : 'broadcast to ' + targets.length + ' members'}`);
      for (const w of targets) addTask(run, w, goal, null);
    }
    pushRun(run);
    return run;
  }

  // Memory is kept only for more work on the same ticket: an agent that carries it from ticket to ticket rereads all of it at every step.
  const ticketsOf = (s) => String(s || '').toLowerCase().split(/[\s,+&]+/).map(x => x.replace(/^#/, '')).filter(Boolean);
  function keptTicket(run, w, ticket) {
    const want = ticketsOf(ticket), last = run.tasks.filter(t => t.workerId === w.id).pop(), has = ticketsOf(last?.ticket);
    const how = `For a new ticket, leave out --keep: ${w.name} then starts with a clear memory, so put everything needed in the task (branch, files, spec section, what is already done).`;
    if (!want.length) throw new Error(`nothing was sent. --keep is only for more work on the same ticket, so name it: team assign ${w.name} --ticket <ticket> --keep - . ${how}`);
    if (!want.every(x => has.includes(x))) throw new Error(`nothing was sent. ${w.name}'s memory is about ${has.length ? 'ticket ' + has.join(', ') : 'a task without a ticket name'}, not ${want.join(', ')}. ${how}`);
    return last.ticket;
  }
  function addTask(run, w, prompt, by, fresh = false, ticket = '') {
    const t = { id: uid(), ticket, worker: w.name, workerId: w.id, prompt, by, status: 'queued', output: '', createdAt: Date.now(), startedAt: 0, endedAt: 0 };
    run.tasks.push(t);
    const src = by ? `manager ${by}` : `team ${run.team}`;
    if (w.status === 'idle' && !w.queue.length) ctx.dispatch(w, prompt, src, 0, t.id, fresh);
    else ctx.enqueue(w, prompt, t.id, src, fresh);
    pushRun(run);
    return t;
  }

  // ------------------------------------------------------------ lifecycle callbacks from the server
  function onDispatch(a, taskId) {
    a.currentTask = taskId || null;
    if (!taskId) return;
    const [run, t] = taskById(taskId); if (!t) return;
    t.status = 'running'; t.startedAt = Date.now(); pushRun(run);
  }
  function onDone(a, output) {
    if (a.currentTask) {
      const [run, t] = taskById(a.currentTask);
      a.currentTask = null;
      if (t && t.status === 'running' && (state.questions.some(q => q.status === 'open' && q.fromId === a.id && q.taskId === t.id) || a.queue.some(j => j.taskId === t.id))) {
        t.status = 'blocked'; pushRun(run); return;
      }
      if (t && t.status === 'running') {
        t.status = 'done'; t.output = clip(output, 8000); t.endedAt = Date.now();
        ctx.event('done', `task ${t.id} done by ${t.worker} (team ${run.team})`, a.id);
        if (!run.managerId && run.tasks.every(x => !isOpen(x))) finish(run, 'done', autoSummary(run));
        pushRun(run); wake();
      }
    }
  }
  function onExit(a) {
    for (const r of state.runs) {
      if (r.status !== 'running') continue;
      for (const t of r.tasks) if (t.workerId === a.id && isOpen(t)) { t.status = 'failed'; t.output = 'worker process exited'; t.endedAt = Date.now(); }
      if (r.managerId === a.id) finish(r, 'failed', `manager ${a.name} exited before finishing`);
      else if (!r.managerId && r.tasks.every(x => !isOpen(x))) finish(r, 'done', autoSummary(r));
      pushRun(r);
    }
    wake();
  }
  function finish(run, status, summary) {
    if (run.status !== 'running') return;
    run.status = status; run.summary = summary || run.summary; run.endedAt = Date.now();
    ctx.event(status === 'done' ? 'done' : 'alert', `team ${run.team}: run ${run.id} ${status}${run.manager ? ` (manager ${run.manager})` : ''}`);
    pushRun(run); wake();
    setTimeout(() => brief(`run ${run.id} of team ${run.team} ${status}`), 500);
  }
  function autoSummary(run) {
    const d = run.tasks.filter(t => t.status === 'done').length;
    return `${d}/${run.tasks.length} tasks done. ` + run.tasks.map(t => `${t.worker}: ${clip(t.output.split('\n').filter(Boolean).slice(-1)[0] || t.status, 120)}`).join(' | ');
  }

  // ------------------------------------------------------------ secretary
  function digest(sinceMs) {
    const runs = state.runs.filter(r => (r.endedAt || r.startedAt) >= (sinceMs || 0) || r.status === 'running');
    if (!runs.length) return 'No team activity since the last report.';
    return runs.map(r => {
      const dur = r.endedAt ? Math.round((r.endedAt - r.startedAt) / 1000) + 's' : 'ongoing';
      const lines = [
        `## Team ${r.team} · run ${r.id} · ${r.status} · ${dur}`,
        `Goal: ${r.goal}`,
        r.manager ? `Manager: ${r.manager}` : `No manager (${r.mode})`,
        `Tasks (${r.tasks.length}):`,
        ...r.tasks.map(t => `- [${t.status}] ${t.worker}: ${clip(t.prompt.replace(/\s+/g, ' '), 160)}${t.output ? `\n  result: ${clip(t.output.replace(/\s+/g, ' '), 300)}` : ''}`),
      ];
      if (r.notes.length) lines.push('Manager notes:', ...r.notes.map(n => `- ${clip(n.text, 300)}`));
      if (r.summary) lines.push(`Summary: ${clip(r.summary, 800)}`);
      return lines.join('\n');
    }).join('\n\n');
  }
  let briefPending = false;
  function brief(reason = 'requested') {
    const s = secretary();
    if (!s || !s.alive || isShell(s)) {
      // No AI secretary: publish the built-in digest so reports still exist.
      const text = digest(state.lastBriefAt);
      if (reason === 'requested by you' || !/^No team activity/.test(text)) publish({ name: s?.name || 'auto-report', id: s?.id || null }, `_built-in summary (${s ? s.name + ' is a plain shell' : 'no secretary'})_\n\n` + text);
      return true;
    }
    if (s.status !== 'idle' || s.queue.length) { briefPending = reason; return true; }
    briefPending = false;
    if (state.meta[s.dept]?.crew) { ctx.dispatch(s, `Report needed: ${reason}.`, 'secretary brief', 0, null, true); return true; }
    ctx.dispatch(s, [
      `You are ${s.name}, the secretary. Reason for this report: ${reason}.`,
      `Run \`team digest\` to read what the managers and their teams did since your last report.`,
      `Then write a short, high-level report for the human: what each team set out to do, what got done, what failed or is blocked, and what needs their attention.`,
      `Publish it with: team publish "<markdown report>"   (or write it to a file and run: team publish --file <path>)`,
    ].join('\n'), 'secretary brief', 0);
    return true;
  }
  function onIdle(a) { if (a.role === 'secretary' && briefPending) brief(briefPending); }
  function publish(author, text) {
    const r = { id: uid(), t: Date.now(), author: author.name, text: String(text || '').slice(0, 50_000), since: state.lastBriefAt };
    state.reports.push(r); state.lastBriefAt = r.t;
    const file = path.join(ctx.reportsDir, `${new Date(r.t).toISOString().slice(0, 19).replace(/[:T]/g, '-')}-${author.name}.md`);
    fs.writeFile(file, `# Report by ${author.name}\n_${new Date(r.t).toLocaleString()}_\n\n${r.text}\n`, () => {});
    ctx.emit({ type: 'report', report: r }); save();
    ctx.event('done', `${author.name} published a report`, author.id);
    return r;
  }

  // ------------------------------------------------------------ CLI API (called with the agent resolved from its token)
  async function api(a, cmd, body) {
    const teamName = a.dept;
    switch (cmd) {
      case 'whoami': return { name: a.name, role: a.role, team: teamName };
      case 'members': return { team: teamName, manager: managerOf(teamName)?.name || null, members: membersOf(teamName).map(w => ({ name: w.name, status: w.alive ? (w.status === 'working' ? 'busy' : w.status) : 'exited', queue: w.queue.length, cmd: w.cmd || 'shell', cwd: w.cwd })) };
      case 'assign': {
        if (a.role !== 'manager') throw new Error('only a manager can assign tasks');
        const run = activeRunFor(a) || (() => { const r = { id: uid(), team: teamName, goal: '(ad-hoc)', managerId: a.id, manager: a.name, mode: 'manager', status: 'running', startedAt: Date.now(), tasks: [], notes: [], summary: '' }; state.runs.push(r); return r; })();
        const w = membersOf(teamName).find(x => isNamed(x, body.worker, teamName) || x.id === body.worker);
        if (!w) throw new Error(`no member named "${body.worker}" in team ${teamName}. Members: ${membersOf(teamName).map(x => x.name).join(', ') || 'none'}`);
        if (!w.alive) throw new Error(`${w.name} has exited`);
        if (!String(body.prompt || '').trim()) throw new Error('empty task');
        const ticket = body.keep ? keptTicket(run, w, body.ticket) : clip(body.ticket, 80);
        const t = addTask(run, w, String(body.prompt), a.name, !body.keep, ticket);
        return { task: t.id, worker: w.name, status: t.status, run: run.id };
      }
      case 'wait': {
        const run = activeRunFor(a) || state.runs.slice().reverse().find(r => r.managerId === a.id);
        if (!run) return { done: [], pending: [], note: 'no run' };
        const ids = (body.tasks && body.tasks.length) ? body.tasks : run.tasks.filter(t => !t.reported).map(t => t.id);
        const timeout = Math.min(600, Math.max(1, Number(body.timeout) || 100)) * 1000;
        const pick = () => ids.map(id => run.tasks.find(t => t.id === id)).filter(Boolean);
        const settled = () => openFor(a.id).length > 0 || pick().some(t => !isOpen(t) && !t.reported) || pick().every(t => !isOpen(t));
        waiting.set(a.id, (waiting.get(a.id) || 0) + 1);
        if (!settled()) await new Promise(res => { const tm = setTimeout(done, timeout); function done() { clearTimeout(tm); waiters.delete(chk); res(); } function chk() { if (settled()) done(); } waiters.add(chk); });
        waiting.set(a.id, waiting.get(a.id) - 1);
        const list = pick().filter(t => isOpen(t) || !t.reported || body.tasks?.length);
        for (const t of list) if (!isOpen(t)) t.reported = true;
        save();
        return { run: run.id, questions: openFor(a.id).map(questionText), done: list.filter(t => !isOpen(t)).map(t => ({ task: t.id, worker: t.worker, status: t.status, output: t.output })), pending: list.filter(isOpen).map(t => ({ task: t.id, worker: t.worker, status: t.status })) };
      }
      case 'output': { const w = membersOf(teamName).find(x => isNamed(x, body.worker, teamName)) || all().find(x => isNamed(x, body.worker, '')); if (!w) throw new Error('no such agent'); return { worker: w.name, status: w.status, output: w.lastText || ctx.lastOutput(w) }; }
      case 'report': { const run = activeRunFor(a); if (!run) throw new Error('no active run'); run.notes.push({ t: Date.now(), text: String(body.text || '') }); pushRun(run); ctx.event('info', `${a.name}: ${clip(body.text, 100)}`, a.id); return { ok: true }; }
      case 'done': { const run = activeRunFor(a); if (!run) throw new Error('no active run'); finish(run, 'done', String(body.text || '')); return { ok: true, run: run.id }; }
      case 'ask': { const q = ask(a, body.text, body.for); return { ok: true, id: q.id, to: q.to }; }
      case 'answer': { const q = answer(a, String(body.id || ''), body.text); return { ok: true, to: q.from }; }
      case 'questions': return { open: openFor(a.id).map(questionText), mine: state.questions.filter(q => q.team === a.dept && (q.fromId === a.id || a.role === 'manager')).slice(-12).map(q => `${q.id} [${q.status}] ${q.from}: ${clip(q.text, 200)}${q.answer ? ` => ${clip(q.answer, 300)}` : ''}`) };
      case 'notify': { if (a.role !== 'secretary') throw new Error('only the secretary can notify the human. Use: team ask'); const text = clip(String(body.text || '').trim(), 500); if (!text) throw new Error('empty message'); ctx.event('alert', `${a.name}: ${text}`, a.id); ctx.notifyHuman(a, text); return { ok: true }; }
      case 'digest': return { text: digest(a.role === 'secretary' ? state.lastBriefAt : 0) };
      case 'publish': { if (a.role !== 'secretary') throw new Error('only the secretary can publish reports'); const r = publish(a, body.text); return { ok: true, report: r.id }; }
      default: throw new Error('unknown command ' + cmd);
    }
  }

  return {
    ROLES, setRole, setMeta, meta: () => state.meta, questions, answer, onWaiting, startGoal, onDispatch, onDone, onExit, onIdle, brief, api, digest,
    runs: () => state.runs.slice(-50), reports: () => state.reports.slice(-50),
    cancel(runId) { const r = runById(runId); if (r) finish(r, 'cancelled', 'cancelled by user'); },
  };
};
