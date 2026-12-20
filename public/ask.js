// In-page replacements for alert(), confirm() and prompt(). All return promises.
// Native <dialog> keeps focus inside and stacks above panels that are already open.
'use strict';
(() => {
  function open({ title, text, ok, cancel, input }) {
    return new Promise((resolve) => {
      const back = document.activeElement;
      const d = document.createElement('dialog');
      d.className = 'ask';
      d.innerHTML = '<div class="dialog"><h3></h3><p></p><div class="row end"></div></div>';
      d.querySelector('h3').textContent = title;
      d.querySelector('p').textContent = text;
      d.setAttribute('aria-label', title);
      let field = null;
      if (input) {
        field = document.createElement('input');
        field.value = input.value || ''; field.placeholder = input.placeholder || ''; field.spellcheck = false;
        field.setAttribute('aria-label', input.placeholder || title);
        const list = document.createElement('datalist'); list.id = 'askOptions';
        for (const o of input.options || []) list.appendChild(new Option('', o));
        field.setAttribute('list', list.id);
        const err = document.createElement('p'); err.className = 'err'; err.textContent = input.error || ''; err.setAttribute('role', 'alert');
        d.querySelector('p').after(field, list, err);
        field.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); d.close('ok'); } });
      }
      const button = (label, cls, value) => {
        const b = document.createElement('button');
        b.className = cls; b.textContent = label; b.onclick = () => d.close(value);
        d.querySelector('.row').appendChild(b);
        return b;
      };
      const no = cancel && button(cancel, 'btn', '');
      const yes = button(ok, 'btn solid', 'ok');
      // Esc and Enter belong to this modal only, not to the panel underneath.
      d.addEventListener('keydown', (e) => e.stopPropagation());
      d.addEventListener('mousedown', (e) => { if (e.target === d) d.close(''); });
      d.addEventListener('close', () => { d.remove(); back?.focus?.(); const yes = d.returnValue === 'ok'; resolve(field ? (yes ? field.value.trim() : null) : yes); });
      document.body.appendChild(d);
      d.showModal();
      if (field) { field.focus(); field.select(); } else (no || yes).focus(); // confirmations start on cancel, so a stray Enter is harmless
    });
  }
  window.askConfirm = (title, text, ok, cancel = 'cancel') => open({ title, text, ok, cancel });
  // Resolves to the entered text, or null when cancelled. input: { value, placeholder, options, error }
  window.askText = (title, text, ok, input) => open({ title, text, ok, cancel: 'cancel', input });
  window.showNotice = (title, text) => open({ title, text, ok: 'ok' });
})();
