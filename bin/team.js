#!/usr/bin/env node
// `team` — CLI used by agents running inside the console. Authenticates with NIDUS_TOKEN.
'use strict';
const fs = require('fs');
const url = process.env.NIDUS_URL, token = process.env.NIDUS_TOKEN;
const HELP = `team — talk to your team from inside an agent session

  team whoami                      your name, role and team
  team members                     list team members and their status
  team assign <name> "<task>"      (manager) give a member a task; use "-" to read the task from stdin
                                   --ticket <id>  the ticket (or video, or topic) it is about; the member starts with a clear memory
                                   --keep         with --ticket: more work on the same ticket, so they keep their memory
  team wait [--timeout 100] [ids]  (manager) wait for open tasks and print their results
  team output <name>               show an agent's latest output
  team report "<note>"             (manager) record a progress note
  team done "<summary>"            (manager) finish the current run
  team ask [--for <id>] "<q>"      ask your superior; --for passes on a question you were asked
  team answer <id> "<answer>"      answer a question
  team questions                   questions waiting for you, and recent answers
  team notify "<message>"          (secretary) tell the human something
  team digest                      (secretary) activity since the last report
  team publish "<markdown>"        (secretary) publish a report; or: team publish --file report.md`;

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') return console.log(HELP);
  if (!url || !token) { console.error('team: not running inside a console agent session (NIDUS_URL / NIDUS_TOKEN missing)'); process.exit(2); }
  const flag = (name) => { const i = rest.indexOf(name); if (i < 0) return null; const v = rest[i + 1]; rest.splice(i, 2); return v; };
  const readStdin = () => fs.readFileSync(0, 'utf8');
  let body = {};
  if (cmd === 'assign') { const worker = rest.shift(), ticket = flag('--ticket') || ''; const k = rest.indexOf('--keep'), keep = k >= 0; if (keep) rest.splice(k, 1); let prompt = rest.join(' '); if (prompt === '-' || (!prompt && !process.stdin.isTTY)) prompt = readStdin(); body = { worker, prompt, keep, ticket }; }
  else if (cmd === 'wait') { const t = flag('--timeout'); body = { timeout: t ? Number(t) : 100, tasks: rest }; }
  else if (cmd === 'output') body = { worker: rest[0] };
  else if (cmd === 'ask') { const f = flag('--for'); body = { for: f, text: rest.join(' ') }; }
  else if (cmd === 'answer') { const id = rest.shift(); body = { id, text: rest.join(' ') }; }
  else if (cmd === 'report' || cmd === 'done' || cmd === 'notify') body = { text: rest.join(' ') };
  else if (cmd === 'publish') { const f = flag('--file'); body = { text: f ? fs.readFileSync(f, 'utf8') : (rest.length ? rest.join(' ') : readStdin()) }; }
  const call = async (body) => {
  const res = await fetch(`${url}/api/team/${encodeURIComponent(cmd)}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Nidus-Token': token }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
  if (!res.ok || data.error) { console.error('team: ' + (data.error || `HTTP ${res.status}`)); process.exit(1); }
  return data;
  };
  if (cmd !== 'wait') return print(cmd, await call(body));
  // Wait in short requests: one long request would be cut off after 5 minutes and lose the result.
  const until = Date.now() + (body.timeout || 100) * 1000;
  for (;;) {
    const d = await call({ ...body, timeout: Math.max(1, Math.min(50, (until - Date.now()) / 1000)) });
    if (d.done.length || d.questions?.length || !d.pending.length || Date.now() >= until - 1000) return print(cmd, d);
  }
}

function print(cmd, d) {
  switch (cmd) {
    case 'whoami': return console.log(`${d.name} · ${d.role} · team ${d.team}`);
    case 'members':
      console.log(`team ${d.team} · manager: ${d.manager || 'none'}`);
      if (!d.members.length) console.log('  (no members)');
      for (const m of d.members) console.log(`  ${m.name.padEnd(12)} ${m.status.padEnd(7)} ${m.queue ? `queue ${m.queue}  ` : ''}${m.cmd.split(' ')[0]}`);
      return;
    case 'assign': return console.log(`assigned task ${d.task} to ${d.worker} (${d.status})`);
    case 'wait':
      for (const q of d.questions || []) console.log(`\n=== question ===\n${q}`);
      for (const t of d.done) console.log(`\n=== ${t.worker} · task ${t.task} · ${t.status} ===\n${t.output || '(no output)'}`);
      if (d.pending.length) console.log(`\nstill running: ${d.pending.map(t => `${t.worker} (${t.task})`).join(', ')} — run \`team wait\` again`);
      else if (!d.done.length) { if (!d.questions?.length) console.log('no open tasks'); }
      else console.log('\nall tasks finished');
      return;
    case 'output': return console.log(`--- ${d.worker} (${d.status}) ---\n${d.output}`);
    case 'digest': return console.log(d.text);
    case 'ask': return console.log(`question ${d.id} sent to ${d.to}. End your turn now; the answer arrives as a new message.`);
    case 'answer': return console.log(`answer sent to ${d.to}`);
    case 'questions': return console.log([...(d.open.length ? ['waiting for you:', ...d.open] : ['nothing waiting for you']), ...(d.mine.length ? ['', 'recent:', ...d.mine] : [])].join('\n'));
    case 'done': return console.log(`run ${d.run} finished`);
    case 'publish': return console.log(`report ${d.report} published`);
    default: return console.log(d.ok ? 'ok' : JSON.stringify(d, null, 2));
  }
}
main().catch(e => { console.error('team: ' + e.message); process.exit(1); });
