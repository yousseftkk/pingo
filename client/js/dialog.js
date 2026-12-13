'use strict';
/*
 * In-page dialogs: they replace the browser's prompt(), confirm() and alert() pop-ups.
 *
 *   showDialog({ title, text, fields, ok, cancel, danger, opener })  ->  Promise
 *
 * The promise resolves with an object of the typed values ({} when there are no fields),
 * or with null when the person cancels (Cancel button, Esc, or a tap outside the card).
 *   fields: [{ name, label, placeholder, hint, lower, required, suggest }]
 *     lower    = turn the value into lower case (usernames)
 *     required = the dialog refuses to close while the field is empty
 *     suggest  = list of names shown as one-tap chips that add/remove the name in a comma list
 */
function showDialog(opts) {
  return new Promise(function (resolve) {
    const opener = opts.opener || document.activeElement;
    const fields = opts.fields || [];
    const el = function (tag, cls, text) {
      const n = document.createElement(tag);
      if (cls) n.className = cls;
      if (text) n.textContent = text;
      return n;
    };

    const backdrop = el('div', 'dlg-backdrop');
    const card = el('form', 'dlg');
    card.setAttribute('role', 'dialog');
    card.setAttribute('aria-modal', 'true');
    card.noValidate = true;
    const title = el('h2', 'dlg-title', opts.title);
    title.id = 'dlg-title';
    card.setAttribute('aria-labelledby', title.id);
    card.appendChild(title);
    if (opts.text) card.appendChild(el('p', 'dlg-text', opts.text));

    const inputs = {};
    fields.forEach(function (f) {
      const wrap = el('label', 'dlg-field');
      wrap.appendChild(el('span', 'dlg-label', f.label));
      const input = el('input');
      input.type = 'text';
      input.autocomplete = 'off';
      input.autocapitalize = 'none';
      input.spellcheck = false;
      input.enterKeyHint = 'done';
      if (f.placeholder) input.placeholder = f.placeholder;
      wrap.appendChild(input);
      if (f.hint) wrap.appendChild(el('span', 'dlg-hint', f.hint));
      card.appendChild(wrap);
      inputs[f.name] = input;

      if (f.suggest && f.suggest.length) {
        const row = el('div', 'dlg-chips');
        const names = f.suggest.slice(0, 12);
        const parse = function () { return input.value.split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(Boolean); };
        const paint = function () {
          const picked = parse();
          Array.prototype.forEach.call(row.children, function (b) { b.classList.toggle('on', picked.indexOf(b.dataset.name) !== -1); });
        };
        names.forEach(function (n) {
          const b = el('button', 'dlg-chip', n);
          b.type = 'button';
          b.dataset.name = n;
          b.onclick = function () {
            const picked = parse();
            const i = picked.indexOf(n);
            if (i === -1) picked.push(n); else picked.splice(i, 1);
            input.value = picked.join(', ');
            paint();
            input.focus();
          };
          row.appendChild(b);
        });
        input.addEventListener('input', paint);
        card.appendChild(row);
      }
    });

    const error = el('div', 'dlg-error');
    error.setAttribute('role', 'alert');
    card.appendChild(error);

    const buttons = el('div', 'dlg-buttons');
    let cancelBtn = null;
    if (opts.cancel !== false) {
      cancelBtn = el('button', 'dlg-btn', typeof opts.cancel === 'string' ? opts.cancel : 'Cancel');
      cancelBtn.type = 'button';
      buttons.appendChild(cancelBtn);
    }
    const okBtn = el('button', 'dlg-btn dlg-ok' + (opts.danger ? ' danger' : ''), opts.ok || 'OK');
    okBtn.type = 'submit';
    buttons.appendChild(okBtn);
    card.appendChild(buttons);
    backdrop.appendChild(card);
    document.body.appendChild(backdrop);

    // The card grows out of the button that opened it.
    try {
      const o = opener.getBoundingClientRect();
      const c = card.getBoundingClientRect();
      card.style.transformOrigin = (o.left + o.width / 2 - c.left) + 'px ' + (o.top + o.height / 2 - c.top) + 'px';
    } catch (e) { /* no opener: default origin */ }
    requestAnimationFrame(function () { backdrop.classList.add('open'); });
    const first = fields.length ? inputs[fields[0].name] : okBtn;
    first.focus();

    let done = false;
    function close(result) {
      if (done) return;
      done = true;
      document.removeEventListener('keydown', onKey, true);
      backdrop.classList.remove('open');
      backdrop.classList.add('closing');
      setTimeout(function () { backdrop.remove(); }, 180);
      try { if (opener && opener.focus) opener.focus({ preventScroll: true }); } catch (e) {}
      resolve(result);
    }
    function onKey(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); return; }
      if (e.key === 'Tab') {   // keep the focus inside the card
        const items = Array.prototype.filter.call(card.querySelectorAll('input, button'), function (n) { return !n.disabled; });
        if (!items.length) return;
        const firstItem = items[0], lastItem = items[items.length - 1];
        if (e.shiftKey && document.activeElement === firstItem) { e.preventDefault(); lastItem.focus(); }
        else if (!e.shiftKey && document.activeElement === lastItem) { e.preventDefault(); firstItem.focus(); }
      }
    }
    document.addEventListener('keydown', onKey, true);
    backdrop.addEventListener('mousedown', function (e) { if (e.target === backdrop) close(null); });
    if (cancelBtn) cancelBtn.onclick = function () { close(null); };

    card.addEventListener('submit', function (e) {
      e.preventDefault();
      const values = {};
      for (let i = 0; i < fields.length; i++) {
        const f = fields[i];
        let v = inputs[f.name].value.trim();
        if (f.lower) v = v.toLowerCase();
        if (f.required && !v) {
          error.textContent = 'Enter ' + (f.errorName || f.label.toLowerCase()) + '.';
          card.classList.remove('shake'); void card.offsetWidth; card.classList.add('shake');
          inputs[f.name].focus();
          return;
        }
        values[f.name] = v;
      }
      okBtn.classList.add('pulse');   // instant feedback that the tap registered
      close(values);
    });
    card.addEventListener('input', function () { error.textContent = ''; });
  });
}

/** A message with one OK button, in place of alert(). */
function showNotice(text, title, opener) {
  return showDialog({ title: title || 'Could not do that', text: text, ok: 'OK', cancel: false, opener: opener });
}
