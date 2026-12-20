// Claude accounts. Each one is a separate Claude Code config folder (CLAUDE_CONFIG_DIR) with its own login.
// Signing in is done by the person through `claude auth login`; this module never reads or stores credentials.
'use strict';
const fs = require('fs');
const store = require('./store');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// Which agent CLIs can be started from here? Looks through PATH without running anything.
const TOOLS = ['claude', 'codex', 'gemini', 'copilot'];
function installed(name) {
  const key = Object.keys(process.env).find(k => k.toLowerCase() === 'path');
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', '.ps1'] : [''];
  return (process.env[key] || '').split(path.delimiter).filter(Boolean).some(d => exts.some(x => fs.existsSync(path.join(d, name + x))));
}
const tools = () => Object.fromEntries(TOOLS.map(t => [t, installed(t)]));

module.exports = function createAccounts(ctx) {
  // ctx: { file, root, agents, createAgent, killAgent, event, emit }
  let saved = [];
  saved = store.load(ctx.file, []);
  const status = new Map(); // account id -> { loggedIn, email, plan, error }
  const save = () => store.save(ctx.file, saved);
  const get = (id) => saved.find(a => a.id === id) || null;
  const dirOf = (id) => path.join(ctx.root, id);
  const list = () => [{ id: '', name: 'default' }, ...saved].map(a => ({ ...a, ...(status.get(a.id) || { checking: true }) }));
  const push = () => ctx.emit({ type: 'accounts', accounts: list() });

  // '' is the normal login in ~/.claude and keeps the environment as it is. For other accounts, inherited
  // Claude settings are dropped: a token or key in the environment would win over the account's own login.
  function envFor(id, base = process.env) {
    if (!id) return { ...base };
    const env = Object.fromEntries(Object.entries(base).filter(([k]) => !/^(CLAUDE|ANTHROPIC_)/i.test(k)));
    env.CLAUDE_CONFIG_DIR = dirOf(id);
    return env;
  }
  const configDir = (id) => id ? dirOf(id) : (process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'));

  // Arguments are fixed strings, so going through the shell (needed for claude.cmd installs) is safe.
  const claude = (id, args) => new Promise(res => execFile('claude', args, { env: envFor(id), shell: process.platform === 'win32', windowsHide: true, timeout: 30_000 }, (err, stdout) => res({ err, stdout: String(stdout || '') })));
  async function refresh(id) {
    if (!installed('claude')) { const s = { loggedIn: false, error: 'Claude Code is not installed' }; status.set(id, s); push(); return s; }
    const { err, stdout } = await claude(id, ['auth', 'status', '--json']); // exits 1 when signed out, still printing JSON
    let s; try { const j = JSON.parse(stdout); s = { loggedIn: !!j.loggedIn, email: j.email || '', plan: j.subscriptionType || '' }; }
    catch { s = { loggedIn: false, error: err ? 'Could not run claude' : 'Unexpected reply from claude.' }; }
    status.set(id, s); push(); return s;
  }
  const refreshAll = () => Promise.all(['', ...saved.map(a => a.id)].map(refresh));

  function add(input) {
    const name = String(input || '').trim().slice(0, 40);
    const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (!id) throw new Error('Enter a name, such as "work".');
    if (id === 'default' || get(id)) throw new Error(`There is already an account called "${name}".`);
    fs.mkdirSync(dirOf(id), { recursive: true });
    saved.push({ id, name }); save(); push(); refresh(id);
    return id;
  }
  const usedBy = (id) => [...ctx.agents.values()].filter(a => a.account === id && !a.temp).map(a => a.name);
  function assertUnused(id) { const u = usedBy(id); if (u.length) throw new Error(`Still used by ${u.join(', ')}. Switch them to another account first.`); }
  function remove(id) {
    if (!get(id)) return;
    assertUnused(id); saved = saved.filter(a => a.id !== id); status.delete(id); save(); push();
    ctx.event('info', `account ${id} removed from the console; its folder is kept at ${dirOf(id)}`);
  }
  async function logout(id) { if (!get(id)) return; assertUnused(id); await claude(id, ['auth', 'logout']); await refresh(id); }

  // Opens a terminal running the sign-in, and closes it once the account is signed in.
  // api: sign in to the Anthropic Console (pay per use) for accounts whose plan doesn't include Claude Code.
  function login(id, api) {
    const acc = get(id); if (!acc) throw new Error('Unknown account.');
    if (!installed('claude')) throw new Error('Claude Code is not installed on this PC, so there is nothing to sign in to yet.');
    const open = [...ctx.agents.values()].find(a => a.temp && a.account === id); if (open) return open.id;
    const a = ctx.createAgent({ name: `sign in: ${acc.name}`, dept: 'accounts', cmd: api ? 'claude auth login --console' : 'claude auth login', cwd: os.homedir(), account: id, temp: true, color: '#e5c15a' });
    const until = Date.now() + 10 * 60_000;
    const poll = async () => {
      if (ctx.agents.get(a.id) !== a) return;
      const s = await refresh(id);
      if (s.loggedIn) { ctx.event('done', `account ${acc.name} signed in`); return setTimeout(() => ctx.agents.get(a.id) === a && ctx.killAgent(a.id), 1500); }
      if (Date.now() < until) setTimeout(poll, 4000);
    };
    setTimeout(poll, 4000);
    return a.id;
  }
  return { list, tools, get, add, remove, login, logout, refreshAll, envFor, configDir };
};
