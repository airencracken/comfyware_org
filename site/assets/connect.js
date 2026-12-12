// SPDX-License-Identifier: AGPL-3.0-or-later
// The menu is built in memory only. Never turn a typed address into a link
// or contact a host to check it.
(() => {
  const builder = document.querySelector('.builder');
  const fields = document.getElementById('app-fields');
  const output = document.getElementById('menu-list');
  const status = document.getElementById('menu-status');
  const copy = document.getElementById('copy-menu');
  const apps = ['Imvault', 'Folkweave', 'Tidings', 'Overlook', 'Songstead', 'Witmoot'];
  const rows = apps.map(name => {
    const id = name.toLowerCase();
    const row = document.createElement('div');
    const label = document.createElement('label');
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.checked = ['imvault', 'tidings'].includes(id);
    label.append(check, name);
    const input = document.createElement('input');
    input.type = 'url';
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.maxLength = 2048;
    input.placeholder = 'https://' + id + '.example.org';
    input.setAttribute('aria-label', name + ' address');
    input.setAttribute('aria-describedby', 'menu-status');
    input.hidden = !check.checked;
    row.append(label, input);
    fields.append(row);
    return { id, name, check, input };
  });

  function address(raw) {
    if (!/^https?:\/\/[^/@]+(?:\/|$)/i.test(raw) || /[\\?#\s\u0000-\u001f]/.test(raw) || /%(?![\da-f]{2})/i.test(raw)) return null;
    try {
      const url = new URL(raw);
      if (!url.hostname || url.username || url.password || url.port === '0' || url.href.length > 2048) return null;
      return url.href;
    } catch { return null; }
  }

  function update() {
    const picks = [];
    const addresses = new Map();
    let problem = '';
    for (const {id, name, check, input} of rows) {
      input.hidden = !check.checked;
      input.removeAttribute('aria-invalid');
      if (!check.checked) continue;
      const raw = input.value.trim();
      const url = address(raw || input.placeholder);
      if (!url) {
        input.setAttribute('aria-invalid', 'true');
        problem ||= 'Give ' + name + ' an HTTP or HTTPS address without credentials, a query or a fragment.';
      } else {
        const key = url.replace(/\/+$/, '');
        const duplicate = addresses.get(key);
        if (duplicate) {
          duplicate.input.setAttribute('aria-invalid', 'true');
          input.setAttribute('aria-invalid', 'true');
          problem ||= 'Use different addresses for ' + duplicate.name + ' and ' + name + '.';
        }
        addresses.set(key, { name, input });
      }
      picks.push({id, url});
    }
    const json = JSON.stringify(picks);
    if (picks.length < 2) problem = 'Choose at least two apps to connect.';
    if (json.length > 8192) problem = 'Shorten the addresses to fit the 8 KiB menu limit.';
    output.value = problem ? '' : json;
    copy.disabled = Boolean(problem);
    const sample = rows.some(({check, input}) => check.checked && !input.value.trim());
    status.textContent = problem || (sample ? 'Example addresses included. Replace them before use.' :
      'Use this list for ' + picks.map(({id}) => id.toUpperCase() + '_APPS').join(', ') + '.');
  }
  fields.addEventListener('input', update);
  copy.addEventListener('click', async () => {
    const text = output.value;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      if (text === output.value) status.textContent = 'Copied the menu. Replace any example addresses before use.';
    } catch {
      if (text !== output.value) return;
      output.focus();
      output.select();
      status.textContent = 'Menu selected. Use your browser’s Copy command.';
    }
  });
  update();
  builder.hidden = false;
})();
