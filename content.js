// Recruiter Smart Replies — Gmail content script (Manifest V3)
// Responsibilities:
//  1. Detect the active Gmail compose box.
//  2. Show a slash-command suggestion dropdown as you type "/shortcut".
//  3. Insert the chosen template, auto-filling known blanks.
//  4. Detect any remaining {{Placeholders}} and surface a "fill blanks" bar.
//  5. Warn (and offer a bypass) if you try to send with unfilled blanks.

(function () {
  'use strict';

  const STORAGE_KEY = 'rsr_state';
  const PLACEHOLDER_RE = /\{\{\s*([\w .'-]+?)\s*\}\}/g;

  let state = null;
  let activeCompose = null;     // the currently focused compose body element
  let suggestionBox = null;     // slash-command dropdown element
  let suggestionItems = [];     // current filtered replies
  let suggestionIndex = 0;
  let blanksBar = null;         // "fill blanks" floating bar element
  let sendBypass = false;       // allows one send to bypass the blank warning

  // ---------- storage ----------

  function loadState(cb) {
    chrome.storage.local.get(STORAGE_KEY, (res) => {
      state = (res && res[STORAGE_KEY]) || { replies: [], settings: {} };
      if (cb) cb();
    });
  }

  // ---------- compose detection ----------

  function isComposeBox(el) {
    return (
      el &&
      el.nodeType === Node.ELEMENT_NODE &&
      el.getAttribute('role') === 'textbox' &&
      el.getAttribute('contenteditable') === 'true'
    );
  }

  function getComposeBoxes() {
    return Array.from(document.querySelectorAll('div[role="textbox"][contenteditable="true"]'))
      .filter((el) => el.getAttribute('aria-label') && /message body/i.test(el.getAttribute('aria-label')));
  }

  // Returns the compose window that CONTAINS el (or the active compose box).
  // The window boundary is the enclosing dialog — Gmail compose opens in one.
  // If we cannot identify it, we return null (never another window) and the
  // caller leaves everything blank rather than guess.
  function getComposeWindowFor(el) {
    let node = el || activeCompose;
    while (node && node.parentElement && node.parentElement !== document.body && node.parentElement !== document.documentElement) {
      const role = node.getAttribute && node.getAttribute('role');
      if (role === 'dialog') return node;
      node = node.parentElement;
    }
    return null;
  }

  function getComposeWindow() {
    return getComposeWindowFor(activeCompose);
  }

  // The message-body compose inside a window (null if none / ambiguous).
  function findComposeInWindow(win) {
    if (!win) return null;
    const boxes = getComposeBoxes().filter((b) => win.contains(b));
    return boxes[0] || null;
  }

  // Walk up from any element to find the compose window containing it.
  function findWindowFor(el) {
    return getComposeWindowFor(el);
  }

  function isChipLike(el) {
    if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
    // Buttons and list items are UI chrome — never a contact.
    const role = (el.getAttribute('role') || '').toLowerCase();
    if (role === 'button' || role === 'listitem' || role === 'option' ||
        role === 'menuitem' || role === 'checkbox' || role === 'radio' || role === 'tab') return false;
    // Must carry a human-like name: at least 2 letters, not a chrome label.
    const text = (el.innerText || el.textContent || '').trim();
    const letters = (text.match(/[A-Za-z]/g) || []).length;
    if (letters < 2) return false;               // icon-only element
    if (text.length > 80) return false;
    return true;
  }

  function isAboveBody(el, body) {
    if (!el || !body) return false;
    const r = el.getBoundingClientRect();
    const bodyR = body.getBoundingClientRect();
    return r.top < bodyR.top;
  }

  function fieldLabel(el) {
    // Every human-readable hint Gmail puts on a field: aria-label, placeholder,
    // name, data-name, id. Lowercased.
    return [
      el.getAttribute('aria-label'),
      el.getAttribute('placeholder'),
      el.getAttribute('name'),
      el.getAttribute('data-name'),
      el.id
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }

  function getToField() {
    const win = getComposeWindow();
    if (!win) return null;
    // 1) Field with an explicit To-ish label/placeholder in the same window.
    for (const el of win.querySelectorAll('input, textarea, div[contenteditable="true"], [role="textbox"], [role="combobox"]')) {
      if (el === activeCompose) continue;
      const label = fieldLabel(el);
      if (!label.trim()) continue;
      if (/message body|compose|body/i.test(label)) continue;
      if (/\bto\b|recipient/i.test(label)) return el;
    }
    // 2) Chip-based field — a container of name badges above the body.
    // (Selected contacts render as pills without an explicit To label.)
    const body = findComposeInWindow(win);
    if (!body) return null;
    const all = Array.from(win.getElementsByTagName('*'));
    for (const el of all) {
      if (el === body || body.parentElement === el) continue;
      if (el.contains(body)) continue;
      const kids = Array.from(el.children || []);
      if (!kids.some(isChipLike)) continue;
      if (!isAboveBody(el, body)) continue;
      return el;
    }
    return null;
  }

  // Read the recipient text from the To field, preferring the FIRST CHIP
  // (the first recipient) and falling back to the field's own text/value.
  function toFieldText(field) {
    if (!field) return '';
    const kids = Array.from(field.children || []);
    for (const kid of kids) {
      if (isChipLike(kid)) {
        const t = (kid.innerText || kid.textContent || '').trim();
        if (t) return t;
      }
    }
    if ('value' in field && field.value) return field.value.trim();
    return (field.innerText || field.textContent || '').trim();
  }

  function getSubjectField() {
    // The subject field inside the same compose window.
    const win = getComposeWindow();
    if (!win) return null;
    for (const el of win.querySelectorAll('input, textarea, div[contenteditable="true"], [role="textbox"], [role="combobox"]')) {
      if (el === activeCompose) continue;
      const label = fieldLabel(el);
      if (!label.trim()) continue;
      if (/subject/i.test(label)) return el;
    }
    return null;
  }

  // ---------- caret helpers ----------

  function caretRect() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let rect = sel.getRangeAt(0).getBoundingClientRect();
    if (!rect || (rect.width === 0 && rect.height === 0)) {
      // Empty range: fall back to the compose box position.
      if (activeCompose) rect = activeCompose.getBoundingClientRect();
    }
    return rect;
  }

  // ---------- slash command parsing ----------

  function textBeforeCaret() {
    // Plain-text content of the compose box from its start up to the caret.
    // Using a Range (not innerText) keeps this accurate regardless of how Gmail
    // splits lines into <div>/<br> nodes.
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !activeCompose) return null;
    const range = sel.getRangeAt(0);
    const pre = document.createRange();
    pre.selectNodeContents(activeCompose);
    try {
      pre.setEnd(range.endContainer, range.endOffset);
    } catch (e) {
      return null;
    }
    return pre.toString();
  }

  function getSlashToken() {
    // Returns { text } describing the slash token right before the caret,
    // or null if the caret is not at the end of a "/word" token.
    if (!activeCompose) return null;
    const text = textBeforeCaret();
    if (text == null) return null;
    const match = text.match(/(^|\s)\/([\w-]*)$/);
    if (!match) return null;
    return { text: match[2] };
  }

  // ---------- suggestion dropdown ----------

  function ensureSuggestionBox() {
    if (suggestionBox) return suggestionBox;
    suggestionBox = document.createElement('div');
    suggestionBox.className = 'rsr-suggest';
    suggestionBox.style.display = 'none';
    suggestionBox.addEventListener('mousedown', (e) => e.preventDefault()); // keep focus
    document.body.appendChild(suggestionBox);
    return suggestionBox;
  }

  function renderSuggestions(token) {
    if (!state) return;
    const q = (token || '').toLowerCase();
    suggestionItems = state.replies
      .filter((r) => !q || r.shortcut.toLowerCase().includes(q) || (r.title || '').toLowerCase().includes(q))
      .slice(0, 8);
    suggestionIndex = 0;

    const box = ensureSuggestionBox();
    if (suggestionItems.length === 0) {
      box.style.display = 'none';
      return;
    }
    box.innerHTML = '';
    suggestionItems.forEach((r, i) => {
      const item = document.createElement('div');
      item.className = 'rsr-suggest-item' + (i === 0 ? ' rsr-active' : '');
      item.innerHTML =
        '<span class="rsr-shortcut">/' + escapeHtml(r.shortcut) + '</span>' +
        '<span class="rsr-title">' + escapeHtml(r.title || r.shortcut) + '</span>';
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        applySuggestion(r);
      });
      box.appendChild(item);
    });
    const rect = caretRect();
    if (rect) {
      box.style.left = Math.max(8, rect.left) + 'px';
      box.style.top = rect.bottom + 6 + 'px';
    }
    box.style.display = 'block';
  }

  function hideSuggestions() {
    if (suggestionBox) suggestionBox.style.display = 'none';
  }

  function highlightSuggestion() {
    const items = suggestionBox.querySelectorAll('.rsr-suggest-item');
    items.forEach((el, i) => el.classList.toggle('rsr-active', i === suggestionIndex));
    const active = items[suggestionIndex];
    if (active) active.scrollIntoView({ block: 'nearest' });
  }

  // Save the caret position inside the active compose box.
  function saveCaret() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !activeCompose) return null;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (!activeCompose.contains(node)) return null;
    return { node: node, offset: range.startOffset };
  }

  // Restore the caret at a saved position (collapsed). Falls back to the end
  // of the compose box if the original node disappeared.
  function restoreCaret(saved) {
    const sel = window.getSelection();
    if (!saved) return;
    // Re-use the same text node if it still exists inside the compose box.
    if (document.contains(saved.node) && activeCompose.contains(saved.node)) {
      const range = document.createRange();
      const len = saved.node.nodeType === Node.TEXT_NODE
        ? saved.node.textContent.length
        : saved.node.childNodes.length;
      range.setStart(saved.node, Math.min(saved.offset, len));
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
      return;
    }
    // Node is gone: try to clamp to the new text, then fall back to end.
    const end = document.createRange();
    end.selectNodeContents(activeCompose);
    end.collapse(false);
    sel.removeAllRanges();
    sel.addRange(end);
  }

  function applySuggestion(reply) {
    const caretBefore = saveCaret();
    const token = getSlashToken();
    if (token) {
      // Delete the typed "/token" (including the slash).
      const sel = window.getSelection();
      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      if (node && node.nodeType === Node.TEXT_NODE) {
        const start = range.startOffset - (token.text.length + 1);
        if (start >= 0) {
          const del = document.createRange();
          del.setStart(node, start);
          del.setEnd(node, range.startOffset);
          // Remember where the token started, so we can put the caret back there.
          const insertNode = node;
          const insertOffset = start;
          del.deleteContents();
          // Restore the caret at the token position (not the end of the box).
          if (document.contains(insertNode) && activeCompose.contains(insertNode)) {
            const range2 = document.createRange();
            const len = insertNode.textContent.length;
            range2.setStart(insertNode, Math.min(insertOffset, len));
            range2.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range2);
          } else {
            restoreCaret(caretBefore);
          }
        }
      }
    } else {
      // No slash token — restore the caret just in case a click moved it.
      restoreCaret(caretBefore);
    }
    hideSuggestions();
    insertTemplateBody(reply.body, true);
  }

  // ---------- insertion + auto-fill ----------

  function guessCandidateName() {
    // Read the recipient from the To field of the same compose window and
    // return the FIRST recipient's FIRST NAME.
    const to = getToField();
    if (!to) return '';
    const raw = toFieldText(to);
    if (!raw) return '';
    // Only the first recipient (separated by comma / semicolon / newline).
    const first = raw.split(/,|;|\n/).map((s) => s.trim()).find(Boolean);
    if (!first) return '';
    // Strip the email address, leaving the display name.
    // "John Doe <john@example.com>" -> "John Doe"; "john@example.com" -> ""
    let display = first.replace(/<[^>]*>/g, '').trim();
    if (!display) {
      // No display name — derive a rough first name from the email local part.
      const m = first.match(/<([^>]+)>/) || first.match(/[\w.+-]+@[\w.+-]+/);
      const email = m ? m[1] || m[0] : '';
      display = (email.split('@')[0] || '').trim();
    }
    if (!display) return '';
    // First name only ("John Doe" -> "John", "john.doe" -> "John").
    // Strip non-name characters first (chip remove-buttons, avatars, etc.).
    const firstWord = (display.split(/[\s._-]+/).filter(Boolean)[0] || '')
      .replace(/[^A-Za-z0-9._'-]/g, '')
      .replace(/^[-._]+|[-._]+$/g, '')
      .trim();
    return capitalize(firstWord);
  }

  function capitalize(s) {
    return (s || '').charAt(0).toUpperCase() + (s || '').slice(1);
  }

  // Read the role from the subject line. Conservative: only matches an
  // explicit "role: X" style pattern — never guesses. Returns '' if unsure.
  function guessRoleFromSubject(subject) {
    if (!subject) return '';
    // Require an explicit delimiter after the keyword ("role: X", "role - X",
    // "position = X"). Anything else stays blank — never guess a role.
    const m = subject.match(/(?:role|position|title|designation)\s*[:\-–=]\s*([^.,;\n()]+)/i);
    if (!m) return '';
    const role = m[1].trim().replace(/^(?:the|a|an|some)\s+/i, '').trim();
    return role.length >= 3 ? role : '';
  }

  function autoFill(body) {
    const settings = (state && state.settings) || {};
    const name = guessCandidateName();
    const role = guessRoleFromSubject(subjectText());
    const map = {
      'Candidate Name': name,
      'Company': settings.company || '',
      'Role': role,
      'Recruiter Name': settings.recruiterName || '',
      'Time': ''
    };
    return body.replace(PLACEHOLDER_RE, (whole, key) => {
      const k = key.trim();
      if (Object.prototype.hasOwnProperty.call(map, k)) {
        return map[k] !== '' ? map[k] : whole;
      }
      return whole; // unknown placeholder left as-is for the user
    });
  }

  function insertTemplateBody(body, doAutoFill) {
    const sel = window.getSelection();
    const caretInCompose =
      activeCompose &&
      sel && sel.rangeCount > 0 &&
      activeCompose.contains(sel.getRangeAt(0).startContainer);

    if (!caretInCompose) {
      // No caret in a compose (e.g. opened from the popup). Reuse the last
      // focused body if it still exists, otherwise fall back to the first.
      if (activeCompose && !document.contains(activeCompose)) activeCompose = null;
      if (!activeCompose) {
        const boxes = getComposeBoxes();
        if (boxes.length) {
          boxes[0].focus();
          activeCompose = boxes[0];
        } else {
          flashMessage('Open a Gmail compose window first, then insert a reply.');
          return;
        }
      }
    }

    const finalBody = doAutoFill ? autoFill(body) : body;
    // Gmail compose is a contenteditable div; insertHTML inserts exactly where
    // the caret is and preserves line breaks (converted to <br>).
    // Never call .focus() here — it can move the caret to the end of the box.
    document.execCommand('insertHTML', false, bodyToHtml(finalBody));
    hideSuggestions();
    // After insertion, scan for any remaining blanks.
    setTimeout(refreshBlanksBar, 0);
  }

  function bodyToHtml(body) {
    return escapeHtml(body).replace(/\r?\n/g, '<br>');
  }

  // ---------- blanks bar ----------

  function subjectText() {
    const subject = getSubjectField();
    if (!subject) return '';
    return subject.value || subject.innerText || subject.textContent || '';
  }

  function collectBlanks() {
    if (!activeCompose) return [];
    const texts = [activeCompose.innerText || '', subjectText()].filter(Boolean);
    const found = new Set();
    for (const text of texts) {
      let m;
      PLACEHOLDER_RE.lastIndex = 0;
      while ((m = PLACEHOLDER_RE.exec(text)) !== null) {
        found.add(m[1].trim());
      }
    }
    return Array.from(found);
  }

  function ensureBlanksBar() {
    if (blanksBar) return blanksBar;
    blanksBar = document.createElement('div');
    blanksBar.className = 'rsr-blanks';
    blanksBar.style.display = 'none';
    document.body.appendChild(blanksBar);
    return blanksBar;
  }

  function refreshBlanksBar() {
    const blanks = collectBlanks();
    const bar = ensureBlanksBar();
    if (blanks.length === 0) {
      bar.style.display = 'none';
      return;
    }
    bar.innerHTML = '';
    const header = document.createElement('div');
    header.className = 'rsr-blanks-header';
    header.textContent = blanks.length + ' unfilled blank' + (blanks.length > 1 ? 's' : '');
    bar.appendChild(header);

    const fields = document.createElement('div');
    fields.className = 'rsr-blanks-fields';
    blanks.forEach((name) => {
      const wrap = document.createElement('label');
      wrap.className = 'rsr-blank-field';
      const span = document.createElement('span');
      span.textContent = name;
      const input = document.createElement('input');
      input.type = 'text';
      input.placeholder = name;
      input.dataset.blank = name;
      wrap.appendChild(span);
      wrap.appendChild(input);
      fields.appendChild(wrap);
    });
    bar.appendChild(fields);

    const actions = document.createElement('div');
    actions.className = 'rsr-blanks-actions';
    const apply = document.createElement('button');
    apply.className = 'rsr-btn rsr-btn-primary';
    apply.textContent = 'Fill blanks';
    apply.addEventListener('mousedown', (e) => {
      e.preventDefault();
      applyBlanks();
    });
    const copy = document.createElement('button');
    copy.className = 'rsr-btn';
    copy.textContent = 'Copy';
    copy.addEventListener('mousedown', (e) => {
      e.preventDefault();
      copyCompose();
    });
    actions.appendChild(apply);
    actions.appendChild(copy);
    bar.appendChild(actions);

    bar.style.display = 'flex';
  }

  function applyBlanks() {
    if (!activeCompose) return;
    const inputs = blanksBar.querySelectorAll('input[data-blank]');
    const values = {};
    inputs.forEach((inp) => { values[inp.dataset.blank] = inp.value; });

    // Replace ONLY the {{Placeholder}} tokens, in place, text node by text node.
    // Bold / links / lists / other formatting stay untouched.
    const walker = document.createTreeWalker(activeCompose, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);

    let changed = false;
    for (const textNode of nodes) {
      const text = textNode.textContent;
      if (text.indexOf('{{') === -1) continue;
      const replaced = text.replace(PLACEHOLDER_RE, (whole, key) => {
        const k = key.trim();
        return values[k] != null && values[k] !== '' ? values[k] : whole;
      });
      if (replaced !== text) {
        textNode.textContent = replaced;
        changed = true;
      }
    }
    // Apply the same values to the subject field, if it lists blanks too.
    const subject = getSubjectField();
    if (subject) {
      const tag = (subject.tagName || '').toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        const before = subject.value;
        subject.value = before.replace(PLACEHOLDER_RE, (whole, key) => {
          const k = key.trim();
          return values[k] != null && values[k] !== '' ? values[k] : whole;
        });
        if (subject.value !== before) {
          changed = true;
          subject.dispatchEvent(new Event('input', { bubbles: true }));
        }
      } else {
        const sWalker = document.createTreeWalker(subject, NodeFilter.SHOW_TEXT);
        const sNodes = [];
        let sn;
        while ((sn = sWalker.nextNode())) sNodes.push(sn);
        for (const textNode of sNodes) {
          const text = textNode.textContent;
          if (text.indexOf('{{') === -1) continue;
          const replaced = text.replace(PLACEHOLDER_RE, (whole, key) => {
            const k = key.trim();
            return values[k] != null && values[k] !== '' ? values[k] : whole;
          });
          if (replaced !== text) {
            textNode.textContent = replaced;
            changed = true;
          }
        }
      }
    }

    if (changed) setTimeout(refreshBlanksBar, 0);
  }

  function copyCompose() {
    const text = activeCompose ? activeCompose.innerText : '';
    if (navigator.clipboard && text) {
      navigator.clipboard.writeText(text).then(
        () => flashMessage('Compose text copied to clipboard.'),
        () => flashMessage('Could not copy — select the text and copy manually.')
      );
    }
  }

  // ---------- send warning ----------

  function findSendButton() {
    const btns = document.querySelectorAll('[role="button"]');
    for (const b of btns) {
      const tip = b.getAttribute('data-tooltip') || '';
      if (/^send/i.test(tip.trim()) || /send/i.test((b.getAttribute('aria-label') || ''))) {
        if (b.offsetParent !== null) return b; // visible
      }
    }
    return null;
  }

  function findSendButtonInWindow(win) {
    if (!win) return null;
    const btns = win.querySelectorAll('[role="button"]');
    for (const b of btns) {
      const tip = b.getAttribute('data-tooltip') || '';
      const label = b.getAttribute('aria-label') || '';
      if (/^send/i.test(tip.trim()) || /send/i.test(label)) {
        if (b.offsetParent !== null) return b; // visible
      }
    }
    return null;
  }

  function hasUnfilledBlanks() {
    if (!activeCompose) return false;
    const texts = [activeCompose.innerText || '', subjectText()].filter(Boolean);
    for (const text of texts) {
      PLACEHOLDER_RE.lastIndex = 0;
      if (PLACEHOLDER_RE.test(text)) return true;
    }
    return false;
  }

  // The compose body that belongs to the window containing the event target.
  // Returns null when the window cannot be identified — never another window.
  function composeForEventTarget(target) {
    const win = findWindowFor(target);
    if (!win) return null;
    return findComposeInWindow(win);
  }

  function interceptSend(e) {
    const compose = composeForEventTarget(e.target);
    if (!compose) return;                   // not a known compose window
    // Gate THIS window's message. Keep activeCompose here so the warning bar
    // (and its Fill-blanks step) target this window's compose.
    activeCompose = compose;
    if (sendBypass) {
      sendBypass = false;
      return;
    }
    if (!hasUnfilledBlanks()) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    showSendWarning();
  }

  function isSendShortcut(e) {
    return (e.ctrlKey || e.metaKey) && e.key === 'Enter';
  }

  // Gmail's Ctrl/Cmd+Enter send shortcut bypasses the Send button, so it is
  // intercepted here directly (in capture phase, before Gmail's own handler).
  function interceptSendShortcut(e) {
    if (!isSendShortcut(e)) return;
    const compose = composeForEventTarget(e.target);
    if (!compose) return;                   // not a known compose window
    // Gate THIS window's message (see interceptSend).
    activeCompose = compose;
    if (sendBypass) {
      sendBypass = false;
      return;
    }
    if (!hasUnfilledBlanks()) return;
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
    showSendWarning();
  }

  function showSendWarning() {
    const bar = ensureBlanksBar();
    // Reuse the blanks bar area to also show the send warning.
    const blanks = collectBlanks();
    bar.innerHTML = '';
    const warn = document.createElement('div');
    warn.className = 'rsr-blanks-header rsr-warn';
    warn.textContent = 'You still have ' + blanks.length + ' unfilled blank' + (blanks.length > 1 ? 's' : '') + '.';
    bar.appendChild(warn);

    const actions = document.createElement('div');
    actions.className = 'rsr-blanks-actions';
    const fill = document.createElement('button');
    fill.className = 'rsr-btn rsr-btn-primary';
    fill.textContent = 'Fill blanks';
    fill.addEventListener('mousedown', (e) => { e.preventDefault(); refreshBlanksBar(); });
    const sendAnyway = document.createElement('button');
    sendAnyway.className = 'rsr-btn';
    sendAnyway.textContent = 'Send anyway';
    sendAnyway.addEventListener('mousedown', (e) => {
      e.preventDefault();
      // Arm the bypass; if a Send button exists, click it to send now.
      // Otherwise the next Ctrl/Cmd+Enter passes through.
      sendBypass = true;
      const btn = findSendButtonInWindow(getComposeWindow());
      if (btn) btn.click();
    });
    actions.appendChild(fill);
    actions.appendChild(sendAnyway);
    bar.appendChild(actions);
    bar.style.display = 'flex';
  }

  // Watch for the send buttons being created/removed (Gmail is a SPA).
  // Every visible Send button in every compose window is gated, and each is
  // only bound once.
  function watchSendButtons() {
    const btns = document.querySelectorAll('[role="button"]');
    for (const b of btns) {
      if (b.dataset.rsrBound) continue;
      const tip = (b.getAttribute('data-tooltip') || '').trim();
      const label = b.getAttribute('aria-label') || '';
      if (!/^send/i.test(tip) && !/send/i.test(label)) continue;
      if (b.offsetParent === null) continue; // hidden — bind later
      b.dataset.rsrBound = '1';
      b.addEventListener('click', interceptSend, true);
    }
  }

  // Intercept Ctrl/Cmd+Enter (and similar send shortcuts) at the document level.
  document.addEventListener('keydown', interceptSendShortcut, true);

  // ---------- flash messages ----------

  let flashEl = null;
  function flashMessage(msg) {
    if (!flashEl) {
      flashEl = document.createElement('div');
      flashEl.className = 'rsr-flash';
      document.body.appendChild(flashEl);
    }
    flashEl.textContent = msg;
    flashEl.style.display = 'block';
    clearTimeout(flashEl._t);
    flashEl._t = setTimeout(() => { flashEl.style.display = 'none'; }, 2600);
  }

  // ---------- events on compose ----------

  function onInput() {
    const token = getSlashToken();
    if (token) renderSuggestions(token.text);
    else hideSuggestions();
    refreshBlanksBar();
  }

  function onKeydown(e) {
    if (suggestionBox && suggestionBox.style.display === 'block') {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        suggestionIndex = Math.min(suggestionIndex + 1, suggestionItems.length - 1);
        highlightSuggestion();
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        suggestionIndex = Math.max(suggestionIndex - 1, 0);
        highlightSuggestion();
        return;
      }
      // Only plain Enter/Tab insert a suggestion — Ctrl/Cmd+Enter is the send
      // shortcut and must fall through to the send gate.
      if ((e.key === 'Enter' || e.key === 'Tab') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        if (suggestionItems[suggestionIndex]) applySuggestion(suggestionItems[suggestionIndex]);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        hideSuggestions();
        return;
      }
    }
  }

  function bindCompose(el) {
    if (el.dataset.rsrBound) return;
    el.dataset.rsrBound = '1';
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKeydown);
    el.addEventListener('focus', () => { activeCompose = el; });
  }

  function sweepComposes() {
    getComposeBoxes().forEach(bindCompose);
    watchSendButtons();
  }

  // Keep state live: popup changes (new replies, settings) reach an open tab.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes[STORAGE_KEY]) return;
    const newVal = changes[STORAGE_KEY].newValue;
    state = newVal && Array.isArray(newVal.replies)
      ? newVal
      : { replies: [], settings: {} };
    // Refresh the dropdown if it's open.
    if (suggestionBox && suggestionBox.style.display === 'block') {
      const token = getSlashToken();
      if (token) renderSuggestions(token.text);
    }
  });

  // ---------- messaging from popup ----------

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.action !== 'insert') return;
    if (msg.body != null) {
      insertTemplateBody(msg.body, msg.autoFill !== false);
      sendResponse({ ok: true });
    }
  });

  // ---------- helpers ----------

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------- boot ----------

  loadState(() => {
    sweepComposes();
    // Gmail builds the compose DOM lazily; watch for changes.
    const observer = new MutationObserver(() => sweepComposes());
    observer.observe(document.body, { childList: true, subtree: true });
    document.addEventListener('focusin', (e) => {
      const t = e.target;
      if (isComposeBox(t)) {
        activeCompose = t;
        bindCompose(t);
      }
    });
  });
})();
