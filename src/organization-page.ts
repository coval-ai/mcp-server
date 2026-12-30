import type { Membership } from './organization-access.js';

function escapeHtml(text: string) {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function page(title: string, content: string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${title} | Coval MCP</title><link rel="stylesheet" href="/organization-picker.css">
    <script defer src="/organization-picker.js"></script></head>
    <body><main><header>Coval <span>/</span> MCP</header><h1>${title}</h1>${content}</main></body></html>`;
}

export function messagePage(title: string, text: string, signIn?: string, revoke = false) {
  return page(title, `<p>${escapeHtml(text)}</p>
    ${signIn ? `<a href="${escapeHtml(signIn)}" target="_blank" rel="noopener noreferrer">Open Coval</a>` : ''}
    ${revoke ? '<form method="post"><button name="confirm" value="yes">Remove all additional access</button></form>' : ''}`);
}

function label(item: Membership) {
  return `<strong>${escapeHtml(item.name)}</strong> <small>${escapeHtml(item.slug || item.id)}</small>`;
}

export function consentPage(client: string, primary: Membership, choices: Membership[], selected: Set<string>) {
  return page('Choose organizations', `
    <p>Only continue if you requested this link. Check the client ID against the one in your conversation.</p>
    <section>OAuth client <code>${escapeHtml(client)}</code>
      <div>Already connected &nbsp; ${label(primary)}</div></section>
    <p>This client can read and make changes with your permissions in each selected organization.
    This applies to all its connections using the same account and primary organization until you remove access.</p>
    <form method="post" id="picker">
      <input type="search" placeholder="Search organizations" aria-label="Search organizations" autocomplete="off">
      <nav><button type="button" id="select">Select visible</button>
      <button type="button" id="clear">Clear all</button><output aria-live="polite"></output></nav>
      <div class="choices">${choices.map(item => `
        <label><input type="checkbox" name="membership" value="${escapeHtml(item.membershipId)}"
        ${selected.has(item.membershipId) ? 'checked' : ''}><span>${label(item)}</span></label>`).join('')}
      <p id="empty" hidden>No matching organizations.</p></div>
      <footer><a href="/organizations/revoke">Remove access across clients</a>
      <button type="submit" name="confirm" value="yes">Save selection</button></footer>
    </form>`);
}

export const pickerScript = `
const form = document.querySelector('#picker');
if (form) {
  const search = form.querySelector('[type=search]');
  const boxes = Array.from(form.querySelectorAll('[name=membership]'));
  function refresh() {
    const count = boxes.filter(box => box.checked).length;
    const hidden = boxes.filter(box => box.checked && box.parentElement.hidden).length;
    form.querySelector('output').textContent = count + ' of 100 selected' +
      (hidden ? ' (' + hidden + ' hidden)' : '');
    form.querySelector('[type=submit]').disabled = count > 100;
    form.querySelector('#empty').hidden = boxes.some(box => !box.parentElement.hidden);
  }
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter') event.preventDefault();
  });
  search.addEventListener('input', () => {
    for (const box of boxes) {
      box.parentElement.hidden = !box.parentElement.textContent.toLowerCase().includes(search.value.trim().toLowerCase());
    }
    refresh();
  });
  form.querySelector('#select').onclick = () => {
    for (const box of boxes) if (!box.parentElement.hidden) box.checked = true;
    refresh();
  };
  form.querySelector('#clear').onclick = () => {
    for (const box of boxes) box.checked = false;
    refresh();
  };
  form.addEventListener('change', refresh);
  refresh();
}`;

export const pickerCss = `
* {box-sizing:border-box}
body {background:#f6f7f9;color:#172338;font:15px/1.45 system-ui,sans-serif;margin:0}
main {background:white;max-width:640px;margin:4vh auto;padding:clamp(18px,5vw,36px);border:1px solid #dce1ea;border-radius:16px;overflow-wrap:anywhere}
header {font-weight:650;letter-spacing:.02em}
header span,small {color:#62738a}
h1 {letter-spacing:-.04em;font-size:28px;margin:20px 0 0}
p {color:#415168}
input,button {font:inherit}
section,input[type=search],.choices {border:1px solid #dce1ea;border-radius:9px;padding:12px;width:100%}
section {background:#f7f9fb;font-size:14px}
section div {margin-top:6px}
code {font-weight:600}
nav,footer,label {display:flex;align-items:center;gap:12px}
nav,footer {flex-wrap:wrap;font-size:14px}
nav {margin:12px 0}
footer {margin-top:22px;justify-content:space-between}
output {margin-left:auto;color:#415168}
.choices {max-height:32vh;overflow:auto;padding:0 12px}
label {padding:11px 0;cursor:pointer;border-bottom:1px solid #eef1f5}
label:last-of-type {border:0}
[hidden] {display:none}
input[type=checkbox] {width:17px;height:17px;accent-color:#2853be;flex-shrink:0}
small {margin-left:4px;font-size:13px}
button {border:none;border-radius:8px;background:#244db3;color:white;padding:10px 18px;cursor:pointer;font-weight:600}
a,nav button {background:transparent;color:#224eaf;padding:0}
button:hover {filter:brightness(.82)}
button:disabled {opacity:.5;cursor:default}
`;
