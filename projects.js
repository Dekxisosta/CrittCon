// Workspaces (project folders shown on the floor), and git worktrees.
'use strict';
const fs = require('fs');
const store = require('./store');
const path = require('path');
const { execFileSync } = require('child_process');

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', windowsHide: true, timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (dir, ...args) => { try { return git(dir, ...args); } catch { return null; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const slug = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// A worktree's .git is a file that points back to the main repository; agents in worktrees belong to that project.
function mainRepo(root) {
  try {
    const f = path.join(root, '.git');
    if (!fs.statSync(f).isFile()) return root;
    const m = fs.readFileSync(f, 'utf8').match(/^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m);
    return m ? path.resolve(root, m[1]) : root;
  } catch { return root; }
}

module.exports = function createProjects(ctx) {
  // ctx: { file, emit, baseDir, agents, createAgent, setMeta, getMeta, event }
  let saved = [];
  saved = store.load(ctx.file, []);
  const save = () => { store.save(ctx.file, saved); ctx.emit({ type: 'workspaces', workspaces: list() }); };
  const list = () => saved.map(p => ({ key: p.toLowerCase(), path: p, name: path.basename(p) }));

  function checkDir(input) {
    const raw = String(input || '').trim().replace(/^"(.*)"$/, '$1').replace(/^~(?=$|[\\/])/, () => require('os').homedir());
    if (!raw) throw new Error('Enter a folder.');
    if (!path.isAbsolute(raw)) throw new Error('Enter the full path to the folder.');
    const dir = path.resolve(raw);
    let st; try { st = fs.statSync(dir); } catch { throw new Error('That folder does not exist.'); }
    if (!st.isDirectory()) throw new Error('That path is a file, not a folder.');
    return dir;
  }
  function add(input) { const dir = checkDir(input); if (!saved.some(p => same(p, dir))) { saved.push(dir); save(); } return dir; }
  function remove(p) { saved = saved.filter(x => !same(x, p)); save(); }

  const hasCommit = (root) => tryGit(root, 'rev-parse', '--verify', 'HEAD') !== null;
  const isRepoRoot = (root) => fs.existsSync(path.join(root, '.git'));
  function worktrees(root) {
    return (tryGit(root, 'worktree', 'list', '--porcelain') || '').split(/\r?\n\r?\n/).filter(Boolean).map(b => ({ path: (b.match(/^worktree (.+)$/m) || [])[1], branch: (b.match(/^branch refs\/heads\/(.+)$/m) || [])[1] || null }));
  }
  // Agents sharing one checkout can't be on different branches, so each AI agent gets its own worktree:
  // the manager on dev, everyone else detached at dev (or HEAD) until they create a branch.
  function placeFor(root, name, isManager) {
    if (!isRepoRoot(root) || !hasCommit(root)) return root;
    const trees = worktrees(root), hasDev = tryGit(root, 'rev-parse', '--verify', 'refs/heads/dev') !== null;
    if (isManager) {
      const on = trees.find(t => t.branch === 'dev'); if (on) return path.resolve(on.path);
      if (!hasDev) return root;
    }
    const dir = path.join(path.dirname(root), `${path.basename(root)}-worktrees`, slug(name) || 'agent');
    if (trees.some(t => t.path && same(t.path, dir))) return dir;
    if (fs.existsSync(dir)) throw new Error(`${dir} already exists and is not a worktree of this project.`);
    if (isManager) git(root, 'worktree', 'add', dir, 'dev');
    else git(root, 'worktree', 'add', '--detach', dir, hasDev ? 'dev' : 'HEAD');
    return dir;
  }

  // ---------------------------------------------------------------- secretary and teams, from templates/ (your own, not in git) or templates.example/
  // New projects go in one folder, where the secretary works too: trusting it once in Claude Code covers the folders inside.
  const home = path.join(path.dirname(ctx.baseDir), 'team-projects');
  const own = path.join(ctx.baseDir, 'templates'), T = fs.existsSync(own) ? own : path.join(ctx.baseDir, 'templates.example'), CREW = path.join(ctx.baseDir, 'crew');
  const fill = (s, v) => s.replace(/\{\{(\w+)\}\}/g, (m, k) => (k in v ? String(v[k]) : m));
  // Claude Code permission rules write absolute paths as //c/Users/...
  const rulePath = (p) => '//' + p.replace(/^([A-Za-z]):/, (m, d) => d.toLowerCase()).replace(/\\/g, '/').replace(/^\/+/, '');
  const both = (rules) => rules.flatMap(r => [`Bash(${r}:*)`, `PowerShell(${r}:*)`]);
  // Teams run in auto mode: Claude Code's safety check decides on commands outside the allow list, and deny rules still
  // win. The secretary (replace) keeps asking you instead.
  // Lean start: few tools, no MCP servers, and no personal settings or hooks.
  function launchCmd(dir, name, { parts, vars, model, tools, permissions, replace }) {
    fs.mkdirSync(dir, { recursive: true });
    const md = path.join(dir, `${name}.md`), js = path.join(dir, `${name}.settings.json`);
    fs.writeFileSync(md, parts.map(p => fill(fs.readFileSync(path.join(T, p), 'utf8'), vars)).join('\n'));
    fs.writeFileSync(js, JSON.stringify({ permissions }, null, 2));
    return `claude --model ${model} --tools "${tools}" --strict-mcp-config --setting-sources project,local --${replace ? '' : 'append-'}system-prompt-file "${md}" --settings "${js}" --permission-mode ${replace ? 'acceptEdits' : 'auto'}`;
  }
  const accountArg = (id) => String(id || '');

  function createSecretary(account) {
    if ([...ctx.agents.values()].some(a => a.role === 'secretary')) throw new Error('There is already a secretary.');
    const name = 'secretary', cwd = home; fs.mkdirSync(cwd, { recursive: true });
    const cmd = launchCmd(path.join(CREW, 'office'), name, { parts: ['secretary.md'], vars: { name }, model: 'haiku', tools: 'Bash,Read', replace: true, permissions: { allow: both(['team']) } });
    ctx.setMeta('office', { crew: true, specialty: 'talks to you for every team' });
    return ctx.createAgent({ name, dept: 'office', role: 'secretary', cmd, cwd, project: 'office', color: '#b493e0', account: accountArg(account), lazy: true });
  }

  function buildTeam({ team, dir, account }) {
    const tpl = JSON.parse(fs.readFileSync(path.join(T, 'lean', 'team.json'), 'utf8'));
    team = slug(team).slice(0, 14); if (!team) throw new Error('Enter a team name.');
    if (team === 'office' || [...ctx.agents.values()].some(a => a.dept === team)) throw new Error(`There is already a team called "${team}".`);
    const raw = String(dir || '').trim().replace(/^"(.*)"$/, '$1') || path.join(home, team);
    if (raw === path.join(home, team)) fs.mkdirSync(home, { recursive: true });
    if (path.isAbsolute(raw) && !fs.existsSync(raw)) { if (!fs.existsSync(path.dirname(raw))) throw new Error(`${path.dirname(raw)} does not exist.`); fs.mkdirSync(raw); }
    const root = checkDir(raw);
    if (!isRepoRoot(root)) {
      if (tryGit(root, 'rev-parse', '--show-toplevel') !== null) throw new Error('That folder is inside another git repository. Pick the repository folder itself.');
      if (fs.readdirSync(root).length) throw new Error('That folder has files but is not a git repository. Run git init and commit them first, so the team starts from your code.');
      git(root, 'init', '-b', 'main');
    }
    if (!hasCommit(root)) {
      if (tryGit(root, 'status', '--porcelain')) throw new Error('Commit your files first, so the team starts from your code.');
      git(root, 'commit', '--allow-empty', '-m', 'chore: start project');
      git(root, 'switch', '-c', 'dev'); // new project: the manager works in the main folder
    } else if (tryGit(root, 'rev-parse', '--verify', 'refs/heads/dev') === null) git(root, 'branch', 'dev');
    const exclude = path.join(root, '.git', 'info', 'exclude');
    try { if (!fs.readFileSync(exclude, 'utf8').includes('.shots/')) fs.appendFileSync(exclude, '\n.shots/\n'); } catch {}

    const crew = tpl.members.map(m => ({ ...m, role: m.role || 'worker', full: `${team}-${m.name}` })), lead = crew.find(m => m.role === 'manager');
    for (const m of crew) m.cwd = placeFor(root, m.full, m === lead);
    const specDir = path.join(lead.cwd, 'docs', 'spec'); fs.mkdirSync(specDir, { recursive: true });
    const base = 5200 + [...ctx.agents.values()].filter(a => ctx.getMeta(a.dept)?.crew).length * 2;
    const roster = crew.filter(m => m !== lead).map(m => `- ${m.name}: ${m.title}`).join('\n');
    add(root); ctx.setMeta(team, { specialty: tpl.specialty, crew: true, root, specDir, spec: specFiles(specDir) });
    crew.forEach((m, i) => {
      const cmd = launchCmd(path.join(CREW, team), m.name, {
        parts: m === lead ? ['lean/_lead.md'] : ['lean/_member.md', `lean/${m.name}.md`], model: m.model, tools: tpl.tools,
        vars: { name: m.name, title: m.title, team, project: path.basename(root), roster, lead: lead.name, specDir: specDir.replace(/\\/g, '/'), port: base + i },
        permissions: { allow: [...both(tpl.allow), `Read(${rulePath(specDir)}/**)`], deny: [...both(tpl.deny), 'Read(**/.env)', 'Read(**/.env.local)'] },
      });
      ctx.createAgent({ name: m.full, dept: team, role: m.role, cmd, cwd: m.cwd, color: m.color, account: accountArg(account), lazy: true });
    });
    ctx.event('order', `team ${team} is ready on ${path.basename(root)}. Everyone sleeps until they get a task.`);
  }

  // ---------------------------------------------------------------- spec files, kept in docs/spec on dev
  const SPEC_EXT = ['.md', '.txt', '.pdf', '.png', '.jpg', '.jpeg', '.webp', '.csv', '.json', '.yml', '.yaml', '.html'];
  const specFiles = (d) => { try { return fs.readdirSync(d).filter(f => SPEC_EXT.includes(path.extname(f).toLowerCase())); } catch { return []; } };
  function addSpec(team, name, data) {
    const meta = ctx.getMeta(team); if (!meta?.specDir) throw new Error('That team has no spec folder.');
    const file = path.basename(name.replace(/\\/g, '/')).replace(/[^\w. ()-]+/g, '_').replace(/^\.+/, '').slice(-100), ext = path.extname(file).toLowerCase();
    if (!SPEC_EXT.includes(ext)) throw new Error(`${name}: agents can't read ${ext || 'files without an extension'}. Save it as PDF, Markdown or text.`);
    if (!Buffer.isBuffer(data) || !data.length) throw new Error(`${name} is empty.`);
    fs.mkdirSync(meta.specDir, { recursive: true });
    fs.writeFileSync(path.join(meta.specDir, file), data);
    const tree = path.resolve(meta.specDir, '..', '..'), rel = `docs/spec/${file}`;
    // If git is busy (the manager may be merging), the file is still there and gets committed with their next change.
    if (tryGit(tree, 'add', '--', rel) !== null) tryGit(tree, 'commit', '-m', `docs: add spec ${file}`, '--', rel);
    ctx.setMeta(team, { spec: specFiles(meta.specDir) });
    ctx.event('info', `spec ${file} added to team ${team}`);
    return file;
  }

  return { list, add, remove, placeFor, checkDir, home, createSecretary, buildTeam, addSpec };
};
module.exports.mainRepo = mainRepo;
