// Recruiter Smart Replies — popup logic
'use strict';

const STORAGE_KEY = 'rsr_state';
const SHORTCUT_RE = /^[a-z0-9-]+$/i;

let state = null;

const $ = (id) => document.getElementById(id);

function loadState(cb) {
  chrome.storage.local.get(STORAGE_KEY, (res) => {
    state = (res && res[STORAGE_KEY]) || { replies: [], settings: {}, freeLimit: 10 };
    if (!Array.isArray(state.replies)) state.replies = [];
    if (!state.settings) state.settings = {};
    if (typeof state.freeLimit !== 'number') state.freeLimit = 10;
    if (cb) cb();
  });
}

function saveState() {
  return new Promise((resolve) => chrome.storage.local.set({ [STORAGE_KEY]: state }, resolve));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function snippet(body) {
  return body.replace(/\{\{[^}]+\}\}/g, '⌈⌉').replace(/\s+/g, ' ').trim().slice(0, 120);
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(t._t);
  t._t = setTimeout(() => { t.hidden = true; }, 2600);
}

// ---------- tabs ----------

function switchTab(name) {
  document.querySelectorAll('.rsr-tab').forEach((b) =>
    b.classList.toggle('rsr-tab-active', b.dataset.tab === name)
  );
  ['replies', 'add', 'settings', 'help'].forEach((p) =>
    ($('pane-' + p)).hidden = p !== name
  );
}

// ---------- render ----------

// Built-in templates are free and never count toward the limit — only
// user-created replies count.
function userRepliesUsed() {
  return state.replies.filter((r) => !r.seed).length;
}

function renderUsage() {
  const used = userRepliesUsed();
  const limit = state.freeLimit;
  const left = Math.max(0, limit - used);
  const builtIn = state.replies.filter((r) => r.seed).length;
  $('usage').textContent =
    used + ' / ' + limit + ' free replies' +
    (builtIn ? ' · ' + builtIn + ' built-in templates included' : '') +
    (left === 0 ? ' — unlimited plan coming soon' : '');
}

function renderList() {
  const list = $('replyList');
  list.innerHTML = '';
  if (state.replies.length === 0) {
    list.innerHTML = '<li class="rsr-hint">No replies yet. Use the Add tab to create one.</li>';
    return;
  }
  state.replies.forEach((r) => {
    const li = document.createElement('li');
    li.className = 'rsr-item';
    li.innerHTML =
      '<div class="rsr-item-top">' +
        '<span class="rsr-item-shortcut">/' + escapeHtml(r.shortcut) + '</span>' +
        '<span class="rsr-item-title">' + escapeHtml(r.title || r.shortcut) + '</span>' +
        (r.seed ? '<span class="rsr-seed">Built-in</span>' : '') +
      '</div>' +
      '<div class="rsr-item-snippet">' + escapeHtml(snippet(r.body)) + '</div>' +
      '<div class="rsr-item-actions">' +
        '<button class="rsr-btn rsr-btn-primary rsr-btn-sm" data-act="insert">Insert</button>' +
        '<button class="rsr-btn rsr-btn-sm" data-act="edit">Edit</button>' +
        '<button class="rsr-btn rsr-btn-sm" data-act="delete">Delete</button>' +
      '</div>';
    li.querySelector('[data-act="insert"]').addEventListener('click', () => insertReply(r));
    li.querySelector('[data-act="edit"]').addEventListener('click', () => startEdit(r));
    li.querySelector('[data-act="delete"]').addEventListener('click', () => deleteReply(r));
    list.appendChild(li);
  });
}

// ---------- insert into Gmail ----------

function insertReply(reply) {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    if (!tab || !/mail\.google\.com/.test(tab.url || '')) {
      toast('Open Gmail and start a compose, then insert.');
      return;
    }
    chrome.tabs.sendMessage(tab.id, { action: 'insert', body: reply.body, autoFill: true }, (resp) => {
      if (chrome.runtime.lastError || !resp || !resp.ok) {
        toast('Could not reach Gmail. Reload the tab and try again.');
      } else {
        toast('Inserted "/' + reply.shortcut + '" — fill any blanks, then send.');
        window.close();
      }
    });
  });
}

// ---------- add / edit ----------

function startEdit(r) {
  $('editId').value = r.id;
  $('shortcut').value = r.shortcut;
  $('title').value = r.title || '';
  $('body').value = r.body;
  $('saveBtn').textContent = 'Update reply';
  $('cancelEdit').hidden = false;
  switchTab('add');
}

function resetForm() {
  $('editId').value = '';
  $('replyForm').reset();
  $('saveBtn').textContent = 'Save reply';
  $('cancelEdit').hidden = true;
}

function onSave(e) {
  e.preventDefault();
  const shortcut = $('shortcut').value.trim();
  const title = $('title').value.trim();
  const body = $('body').value;

  if (!shortcut) return toast('Shortcut is required.');
  if (!SHORTCUT_RE.test(shortcut)) return toast('Shortcut: letters, numbers and dashes only.');
  if (!body.trim()) return toast('Message body cannot be empty.');

  const editId = $('editId').value;
  const dup = state.replies.find((r) => r.shortcut.toLowerCase() === shortcut.toLowerCase() && r.id !== editId);
  if (dup) return toast('That shortcut is already used.');

  if (editId) {
    const r = state.replies.find((x) => x.id === editId);
    if (r) Object.assign(r, { shortcut, title, body });
  } else {
    if (userRepliesUsed() >= state.freeLimit) {
      return toast('Free plan allows ' + state.freeLimit + ' replies (built-in templates are free). Unlimited plan coming soon.');
    }
    state.replies.push({ id: 'u-' + Date.now(), shortcut, title, body, seed: false, createdAt: Date.now() });
  }
  saveState().then(() => {
    resetForm();
    renderUsage();
    renderList();
    switchTab('replies');
    toast('Saved.');
  });
}

function deleteReply(r) {
  if (!confirm('Delete the "/' + r.shortcut + '" reply?')) return;
  state.replies = state.replies.filter((x) => x.id !== r.id);
  saveState().then(() => { renderUsage(); renderList(); });
}

// ---------- settings ----------

function loadSettings() {
  $('setCompany').value = state.settings.company || '';
  $('setRole').value = state.settings.role || '';
  $('setRecruiter').value = state.settings.recruiterName || '';
}

function saveSettings() {
  state.settings.company = $('setCompany').value.trim();
  state.settings.role = $('setRole').value.trim();
  state.settings.recruiterName = $('setRecruiter').value.trim();
  saveState().then(() => toast('Settings saved.'));
}

// ---------- placeholder chips ----------

function insertPlaceholder(name) {
  const ta = $('body');
  const token = '{{' + name + '}}';
  const start = ta.selectionStart || 0;
  const end = ta.selectionEnd || 0;
  ta.value = ta.value.slice(0, start) + token + ta.value.slice(end);
  const pos = start + token.length;
  ta.focus();
  ta.setSelectionRange(pos, pos);
}

// ---------- boot ----------

document.addEventListener('DOMContentLoaded', () => {
  loadState(() => {
    renderUsage();
    renderList();
    loadSettings();
  });

  document.querySelectorAll('.rsr-tab').forEach((b) =>
    b.addEventListener('click', () => switchTab(b.dataset.tab))
  );
  $('replyForm').addEventListener('submit', onSave);
  $('cancelEdit').addEventListener('click', resetForm);
  $('saveSettings').addEventListener('click', saveSettings);
  document.querySelectorAll('.rsr-chip').forEach((c) =>
    c.addEventListener('click', () => insertPlaceholder(c.dataset.ph))
  );
});
