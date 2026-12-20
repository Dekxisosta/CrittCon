// Shared menu, page contents, copy buttons and the critter for every wiki page. To add a page, add it to PAGES.
'use strict';
const PAGES = [
  ['Start here'], ['index.html', 'Overview'], ['start.html', 'Getting started'],
  ['Using agents'], ['floor.html', 'The floor'], ['prompts.html', 'Prompts and pipelines'], ['teams.html', 'Teams and goals'], ['hooks.html', 'Hooks'],
  ['Setup'], ['templates.html', 'Team templates'], ['accounts.html', 'Claude accounts'],
  ['Reference'], ['cli.html', 'The team command'], ['help.html', 'Troubleshooting'],
];
const links = PAGES.filter(p => p[1]), here = location.pathname.split('/').pop() || 'index.html';
const at = links.findIndex(p => p[0] === here), main = document.querySelector('main');
const make = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

const side = make('nav', { className: 'side', id: 'side', ariaLabel: 'Wiki pages' });
for (const [href, name] of PAGES) {
  if (!name) { side.append(make('b', { textContent: href })); continue; }
  const a = make('a', { href, textContent: name }); if (href === here) a.setAttribute('aria-current', 'page'); side.append(a);
}
main.before(side);
const menu = make('button', { className: 'menu', textContent: 'menu' });
menu.setAttribute('aria-expanded', 'false'); menu.setAttribute('aria-controls', 'side');
menu.onclick = () => menu.setAttribute('aria-expanded', side.classList.toggle('open'));
document.querySelector('.top').append(menu);

const heads = [...main.querySelectorAll('h2')];
for (const h of heads) h.id ||= h.textContent.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
if (heads.length > 2) main.querySelector('.lead').after(make('ul', { className: 'toc', ariaLabel: 'On this page' }, ...heads.map(h => make('li', {}, make('a', { href: '#' + h.id, textContent: h.textContent })))));
if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();

for (const pre of main.querySelectorAll('pre')) {
  const box = make('div', { className: 'code' }), b = make('button', { className: 'copy', textContent: 'copy' });
  pre.before(box); box.append(pre, b);
  b.onclick = async () => { try { await navigator.clipboard.writeText(pre.textContent.trim()); b.textContent = 'copied'; } catch { b.textContent = 'select and copy'; } setTimeout(() => b.textContent = 'copy', 1500); };
}
const foot = make('nav', { className: 'next', ariaLabel: 'Previous and next page' });
if (links[at - 1]) foot.append(make('a', { href: links[at - 1][0], textContent: '← ' + links[at - 1][1] }));
if (links[at + 1]) foot.append(make('a', { href: links[at + 1][0], textContent: links[at + 1][1] + ' →' }));
main.append(foot);

// The app's logo critter, drawn the same way: 1 = body, 2 = eye.
const ART = ['0000000110000000', '0000000110000000', '0001111111111000', '0011111111111100', '0011221111221100', '1111221111221111', '1111111111111111', '0011111111111100', '0011111111111100', '0010010000100100', '0010010000100100'];
const cv = document.querySelector('.brand canvas'), cx = cv.getContext('2d');
ART.forEach((row, y) => [...row].forEach((c, x) => { if (c !== '0') { cx.fillStyle = c === '1' ? '#e5c15a' : '#000'; cx.fillRect(x, y + 2, 1, 1); } }));
