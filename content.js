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

  function getToField() {
    // The "To" recipient field inside the same compose window.
    const candidates = document.querySelectorAll('div[role="textbox"][contenteditable="true"]');
    for (const el of candidates) {
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      if (label.includes('to') && !/message body/i.test(label)) return el;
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

  function applySuggestion(reply) {
    const token = getSlashToken();
    if (token) {
      // Delete the typed "/token" (including the slash).
      const sel = window.getSelection();
      const range = sel.getRangeAt(0);
      const node = range.startContainer;
      if (node.nodeType === Node.TEXT_NODE) {
        const start = range.startOffset - (token.text.length + 1);
        if (start >= 0) {
          const del = document.createRange();
          del.setStart(node, start);
          del.setEnd(node, range.startOffset);
          del.deleteContents();
          const collapsed = document.createRange();
          collapsed.selectNodeContents(node);
          collapsed.collapse(false);
          sel.removeAllRanges();
          sel.addRange(collapsed);
        }
      }
    }
    hideSuggestions();
    insertTemplateBody(reply.body, true);
  }

  // ---------- insertion + auto-fill ----------

  function guessCandidateName() {
    const to = getToField();
    if (!to) return '';
    const raw = to.innerText || to.textContent || '';
    // "John Doe <john@example.com>" or "john@example.com" -> "John Doe" / email prefix
    const emailMatch = raw.match(/<([^>]+)>/);
    const source = emailMatch ? emailMatch[1] : raw;
    const namePart = source.split('@')[0];
    if (namePart && namePart.includes('.')) {
      return namePart.split('.').map((s) => capitalize(s)).join(' ');
    }
    // If the raw text already looks like a name, use it.
    const trimmed = raw.replace(/<[^>]+>/g, '').trim();
    if (trimmed && trimmed !== source) return trimmed;
    return capitalize(namePart || '');
  }

  function capitalize(s) {
    return (s || '').charAt(0).toUpperCase() + (s || '').slice(1);
  }

  function todayString() {
    try {
      return new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    } catch (e) {
      return new Date().toDateString();
    }
  }

  function autoFill(body) {
    const settings = (state && state.settings) || {};
    const name = guessCandidateName();
    const map = {
      'Candidate Name': name,
      'Company': settings.company || '',
      'Role': settings.role || '',
      'Recruiter Name': settings.recruiterName || '',
      'Date': todayString(),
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
    if (!activeCompose) {
      // No compose focused yet: focus the first one we can find.
      const boxes = getComposeBoxes();
      if (boxes.length) {
        boxes[0].focus();
        activeCompose = boxes[0];
      } else {
        flashMessage('Open a Gmail compose window first, then insert a reply.');
        return;
      }
    }
    const finalBody = doAutoFill ? autoFill(body) : body;
    // Gmail compose is a contenteditable div; insertHTML honours the caret and
    // preserves line breaks (convert newlines to <br>).
    activeCompose.focus();
    document.execCommand('insertHTML', false, bodyToHtml(finalBody));
    hideSuggestions();
    // After insertion, scan for any remaining blanks.
    setTimeout(refreshBlanksBar, 0);
  }

  function bodyToHtml(body) {
    return escapeHtml(body).replace(/\r?\n/g, '<br>');
  }

  // ---------- blanks bar ----------

  function collectBlanks() {
    if (!activeCompose) return [];
    const text = activeCompose.innerText || '';
    const found = new Set();
    let m;
    PLACEHOLDER_RE.lastIndex = 0;
    while ((m = PLACEHOLDER_RE.exec(text)) !== null) {
      found.add(m[1].trim());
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
    const text = activeCompose.innerText;
    const replaced = text.replace(PLACEHOLDER_RE, (whole, key) => {
      const k = key.trim();
      return values[k] != null && values[k] !== '' ? values[k] : whole;
    });
    // Replace the whole body text. execCommand on a selection replaces it.
    const sel = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(activeCompose);
    sel.removeAllRanges();
    sel.addRange(range);
    activeCompose.focus();
    document.execCommand('insertHTML', false, bodyToHtml(replaced));
    setTimeout(refreshBlanksBar, 0);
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

  function hasUnfilledBlanks() {
    if (!activeCompose) return false;
    PLACEHOLDER_RE.lastIndex = 0;
    return PLACEHOLDER_RE.test(activeCompose.innerText || '');
  }

  function interceptSend(e) {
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
      const btn = findSendButton();
      if (btn) {
        sendBypass = true;
        btn.click();
      }
    });
    actions.appendChild(fill);
    actions.appendChild(sendAnyway);
    bar.appendChild(actions);
    bar.style.display = 'flex';
    if (activeCompose) activeCompose.focus();
  }

  // Watch for the send button being created/removed (Gmail is a SPA).
  let sendButton = null;
  function watchSendButton() {
    const btn = findSendButton();
    if (btn && btn !== sendButton) {
      sendButton = btn;
      btn.addEventListener('click', interceptSend, true);
    } else if (!btn) {
      sendButton = null;
    }
  }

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
      if (e.key === 'Enter' || e.key === 'Tab') {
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
    watchSendButton();
  }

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
