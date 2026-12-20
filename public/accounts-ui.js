// accounts panel: register Claude logins and see which agents use them
'use strict';
(() => {
  const box = $('#acList');
  const nameOf = (id) => S.accounts.find(a => a.id === (id || ''))?.name || id || 'default';
  const options = (sel) => S.accounts.map(a => `<option value="${esc(a.id)}" ${a.id === (sel || '') ? 'selected' : ''}>${esc(a.name)}${a.email ? ` (${esc(a.email)})` : a.checking ? '' : ' (signed out)'}</option>`).join('');
  function render() {
    if (!$('#accountsModal').classList.contains('show')) return;
    const none = S.tools.claude === false;
    box.innerHTML = (none ? `<div class="ac-note">${esc(toolHelp('claude'))}</div>` : '') + S.accounts.map(a => {
      const users = [...S.agents.values()].filter(x => (x.account || '') === a.id && x.kind === 'claude' && !x.temp).map(x => x.name);
      const st = a.checking ? 'checking…' : a.error ? a.error : a.loggedIn ? `${a.email || 'signed in'}${a.plan ? ' · ' + a.plan : ''}` : 'signed out';
      const btn = (act, text) => `<button class="btn" data-act="${act}">${text}</button>`;
      return `<div class="ac-row" data-id="${esc(a.id)}"><i class="dot ${a.loggedIn ? 'running' : ''}" style="animation:none"></i>
        <div><b>${esc(a.name)}</b> <span class="lab">${esc(st)}</span><div class="lab">${users.length ? 'used by ' + users.map(esc).join(', ') : 'no agents'}</div></div>
        <div class="row">${a.id === '' ? '<span class="lab">your normal Claude Code login</span>' : (a.checking ? '' : a.loggedIn ? btn('logout', 'sign out') : none ? '' : btn('login', 'sign in') + btn('api', 'use API billing')) + btn('remove', 'remove')}</div></div>`;
    }).join('');
  }
  async function add(value, error) {
    const name = await askText('add account', 'Name this Claude account so you can recognise it, such as "work". You sign in with its Google account in the next step.', 'add', { value, placeholder: 'account name', error });
    if (name !== null) send({ type: 'accountAdd', name });
  }
  const close = () => $('#accountsModal').classList.remove('show');
  $('#accountsBtn').onclick = () => { $('#accountsModal').classList.add('show'); send({ type: 'accountsRefresh' }); render(); };
  $('#acClose').onclick = close;
  $('#acAdd').onclick = () => add();
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const id = b.closest('.ac-row').dataset.id, name = nameOf(id);
    if (b.dataset.act === 'login') send({ type: 'accountLogin', account: id });
    if (b.dataset.act === 'api' && await askConfirm('use API billing', `Sign in to ${name} through the Anthropic Console? Use this if the account's plan doesn't include Claude Code. Usage is charged per token to that Console account.`, 'continue')) send({ type: 'accountLogin', account: id, api: true });
    if (b.dataset.act === 'logout' && await askConfirm('sign out', `Sign out of ${name} in this console?`, 'sign out')) send({ type: 'accountLogout', account: id });
    if (b.dataset.act === 'remove' && await askConfirm('remove account', `Remove ${name} from this list? Its settings folder stays on this PC, including its login if you haven't signed out.`, 'remove')) send({ type: 'accountRemove', account: id });
  });
  window.Accounts = { options, nameOf, onMessage(m) {
    if (m.type === 'hello' || m.type === 'accounts') { S.accounts = m.accounts || S.accounts; const f = $('#fAccount'), v = f.value; f.innerHTML = options(v); }
    if (m.type === 'accountResult') { if (m.error) add(m.name, m.error); else if (S.tools.claude !== false) send({ type: 'accountLogin', account: m.account }); }
    if (m.type === 'accountLogin') { close(); setTimeout(() => S.agents.has(m.agent) && openTerm(m.agent), 100); }
    if (['hello', 'accounts', 'agent', 'removed'].includes(m.type)) setTimeout(render);
  } };
})();
