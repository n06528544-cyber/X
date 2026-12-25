# Recruiter Smart Replies

A Chrome extension (Manifest V3) that gives recruiters self-filling replies in
Gmail, so they never send the wrong name or forget a candidate.

This is the **first-version MVP** from the product roadmap: shortcuts such as
`/invite`, auto-filled name and role, a warning for unfilled blanks, and 10
recruiting templates. No server is required — everything runs locally with
`chrome.storage`.

## Features

- **Popup manager** — add, edit and delete replies (saved in `chrome.storage`).
- **Slash shortcuts in Gmail** — type `/` + a shortcut (e.g. `/invite`) and pick
  from a dropdown; or click a reply in the popup to insert it.
- **Auto-fill** — when a reply is inserted, the extension fills known blanks from
  context and your settings:
  - `{{Candidate Name}}` ← the Gmail "To" recipient
  - `{{Company}}`, `{{Role}}`, `{{Recruiter Name}}` ← popup **Settings**
  - `{{Date}}` ← today (auto)
- **Missed-blank warning** — any remaining `{{Blank}}` shows a floating bar so you
  can fill it; trying to **Send** with blanks still in the message asks you to fill
  them first (with a "Send anyway" bypass).
- **10 recruiting templates** seeded on install: invite, confirm, reject, offer,
  follow-up, screening, thank-you, assessment, reschedule, onboard.
- **Copy fallback** — a "Copy" button exports the compose text, so insertion never
  blocks you if Gmail changes its layout.

## Install (load unpacked)

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder.
4. Open Gmail, start a compose, and type `/` to see suggestions.

## Files

| File | Purpose |
|------|---------|
| `manifest.json` | MV3 manifest (storage + Gmail host permission only). |
| `background.js` | Service worker; seeds the 10 default templates on install. |
| `content.js` | Gmail integration: slash dropdown, insert, auto-fill, blank warning. |
| `content.css` | Styles for the dropdown, blanks bar and toasts. |
| `popup.html` / `popup.css` / `popup.js` | Reply manager, settings and help. |
| `icons/` | Extension icons (16 / 48 / 128). |

## Roadmap mapping

The roadmap is a ~12-week launch plan. This build covers **Weeks 1–3** (the
public-MVP scope):

- Week 2 — popup to add/edit/delete replies + insert in Gmail with a shortcut. ✅
- Week 3 — auto-fill, missed-blank warning, 10 recruiting templates. ✅
- Week 1 (talk to recruiters) and Weeks 4–12 (beta, privacy policy, store
  submission, launch, payments) are out of scope for this code drop but the data
  model (settings, free-reply limit) is already in place for them.

## Privacy

The extension reads only the text you type and the "To" recipient inside Gmail to
fill replies; nothing is sent to any server. A published privacy policy is required
before the Chrome Web Store submission (roadmap Week 5).
