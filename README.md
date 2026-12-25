# Recruiter Smart Replies

**Self-filling Gmail replies for recruiters.** Type `/invite` in a compose window
a message with the recipient's first name, company, and (when the subject names one) role in one keystroke — with a built-in guard
that warns you before you send a message with blanks still in it.

- **Manifest V3** · **Chrome** · **local-only** (no server, no network calls)
- Status: v1 MVP (Weeks 1–3 of the roadmap) — load unpacked and use it today

![Manifest V3](https://img.shields.io/badge/Manifest-V3-3367d6?logo=googlechrome&logoColor=white)
![Platform](https://img.shields.io/badge/Platform-Chrome%20Extension-F9AB00)
![Data](https://img.shields.io/badge/Data-local%20only-0da678)

## What it does

| Capability | Detail |
|---|---|
| **Slash shortcuts** | Type `/invite`, `/confirm`, `/offer`, … and pick from a dropdown — the message body is inserted at your caret |
| **Auto-fill** | The recipient's first name, your company, role and name fill automatically from context |
| **Blank-warning bar** | Any `{{Blank}}` left in the body (or subject) is listed in a floating bar so you can fill it before sending |
| **Send gate** | Trying to send — by clicking Send **or** pressing Ctrl/Cmd+Enter — with unfilled blanks asks you to fill them first (with a "Send anyway" override) |
| **Popup manager** | Create, edit and delete replies, and insert any of them into Gmail |
| **10 built-in templates** | invite, confirm, reject, offer, follow-up, screening, thank-you, assessment, reschedule, onboard |

## Architecture

The extension is a self-contained MV3 package: four scripts, one stylesheet, one
local store. There is no backend. All data lives in `chrome.storage.local`.

```
┌─────────────────────────────── Recruiter Smart Replies ───────────────────────────────┐
│                                                                                        │
│   ┌──────────────┐      chrome.storage.local      ┌───────────────┐                     │
│   │ background.js │ ◄────────────────────────────► │  content.js   │                     │
│   │ (service     │                                 │  (Gmail page) │                     │
│   │  worker)     │                                 └──────┬────────┘                     │
│   │              │                                        │                             │
│   │ seeds 10     │                                        │ DOM events (input / keydown) │
│   │ templates    │                                        │ suggestions · auto-fill      │
│   │ on install   │                                        │ blanks bar · send gate       │
│   └──────┬───────┘                                        │                             │
│          │                                                ▼                             │
│          ▼                                        ┌───────────────┐                     │
│   ┌──────────────┐      chrome.tabs.sendMessage  │  popup.html   │                     │
│   │ icons/       │ ◄────────────────────────────► │  (extension   │                     │
│   │ (16/48/128)  │        insert request          │  UI)          │                     │
│   └──────────────┘                                 └──────┬────────┘                     │
│                                                          │ chrome.storage.local          │
│                                                          ▼                              │
│                                              ┌────────────────────────┐                 │
│                                              │   rsr_state (local)    │                 │
│                                              │   { replies,           │                 │
│                                              │     settings,          │                 │
│                                              │     freeLimit,         │                 │
│                                              │     installedAt }      │                 │
│                                              └────────────────────────┘                 │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### Component responsibilities

| File | Role |
|------|------|
| `manifest.json` | MV3 manifest. Permissions: `storage` + host permission for `mail.google.com` only (no `tabs`, no `activeTab`, no `history`). Registers the service worker and the Gmail content script |
| `background.js` | Service worker. Seeds the 10 default templates on first install (`seed: true`); keeps `rsr_state` consistent on updates |
| `content.js` | Runs inside Gmail. Detects the compose window, shows the `/` dropdown, inserts replies at the caret, auto-fills known blanks, lists remaining blanks (body **and** subject), gates Send (click and Ctrl/Cmd+Enter) with a fill-first warning |
| `content.css` | Styles for the suggestion dropdown, blanks bar and toasts |
| `popup.html` / `.css` / `.js` | Extension UI. Replies/Add/Settings/Help tabs, reply list with insert/edit/delete, settings (company, role, recruiter name), free-tier meter, placeholder chips |
| `icons/` | 16 / 48 / 128 px icons |

### Live state

The content script listens to `chrome.storage.onChanged`, so new replies and
settings from the popup reach an already-open Gmail tab immediately — no reload
needed.

### Data flow

1. **Insert (popup)** — user clicks *Insert* in the popup → popup sends a
   `chrome.tabs.sendMessage` to the active Gmail tab → `content.js` inserts the
   body (with auto-fill) at the end of the compose box.
2. **Insert (slash command)** — user types `/in` in the compose →
   `content.js` filters replies and shows a dropdown → Enter/Tab/click picks one
   → the token is deleted at the caret, the body is inserted at that exact
   position, and auto-fill runs.
3. **Auto-fill** — `content.js` reads the recipient's first name (from the To
   field of the same compose window, including selected-contact chips), plus
   company/recruiter name from Settings, and the role from the subject line —
   and replaces matching `{{…}}` tokens. **Dates, times and links are never
   filled** — they stay blank for you to fill.
4. **Blanks bar** — any `{{Placeholder}}` still in the body or subject is listed
   in a floating bar with one input per blank. *Fill blanks* replaces exactly
   those tokens (formatting preserved); *Copy* exports the text as a fallback.
5. **Send gate** — before any message can be sent, in **every** compose
   window, the extension checks body and subject for unfilled blanks (Send
   button click **or** Ctrl/Cmd+Enter). Anything found → warning bar with
   *Fill blanks* or *Send anyway* (the bypass applies to exactly one send).

### Storage schema (`chrome.storage.local`, key `rsr_state`)

```jsonc
{
  "replies": [
    {
      "id": "seed-0",            // or "u-<timestamp>" for user-created
      "shortcut": "invite",      // /invite in Gmail
      "title": "Interview invitation",
      "body": "Hi {{Candidate Name}}, ...",
      "seed": true,              // built-in templates: always free, never count
      "createdAt": 1766570353522
    }
  ],
  "settings": {
    "company": "Acme Talent",
    "role": "Software Engineer",
    "recruiterName": "Priya Nair"
  },
  "freeLimit": 10,
  "installedAt": 1766570353522
}
```

## How to use

### Load the extension

1. Open `chrome://extensions`.
2. Enable **Developer mode** (top-right).
3. Click **Load unpacked** and select this folder.
4. Open Gmail and start a compose window.

### First-run setup

1. Click the extension in the toolbar.
2. Open the **Settings** tab: enter your **company** and **your name**.
   These auto-fill matching blanks. The role is read from each subject line —
   never assumed — so add "role: <name>" to the subject for auto-fill.
3. Open the **Replies** tab to browse the 10 built-in templates. You can edit
   any of them, delete it, or keep it as-is.

### Daily workflow

**Option A — slash command (fastest)**

1. In Gmail, start a compose and fill the **To** field.
2. Type `/` and a shortcut — e.g. `/invite`. A dropdown appears; pick with
   arrow keys + Enter, or click.
3. The body is inserted at the caret, auto-filled.
4. Check the floating **blanks bar**: anything you still need to decide —
   `{{Date}}`, `{{Time}}`, `{{Link}}`, `{{Interviewer}}` — stays visible as a
   field. Fill it in and press **Fill blanks**.
5. Send. If blanks are still present, you'll be asked to fill them first (or
   choose *Send anyway*).

**Option B — popup**

1. Click the extension → **Replies** tab.
2. Click **Insert** on any reply. It lands at the end of the compose box.
3. Or use the **Add** tab to create a new reply (shortcut / title / body), then
   insert it the same way. Placeholder chips insert `{{…}}` tokens into the form.

### Built-in templates

| Shortcut | Template |
|----------|----------|
| `/invite` | Interview invitation |
| `/confirm` | Interview confirmation |
| `/reject` | Polite rejection |
| `/offer` | Offer letter sent |
| `/followup` | Follow-up (no response) |
| `/screen` | Screening call |
| `/thankyou` | Thank-you (post-interview) |
| `/assessment` | Assessment task |
| `/reschedule` | Reschedule interview |
| `/onboard` | Welcome / onboarding |

### Auto-fill reference

| Token | Filled from |
|-------|-------------|
| `{{Candidate Name}}` | First recipient in the **To** field (typed text or selected contact chips), first name only |
| `{{Company}}` | Settings → Your company |
| `{{Recruiter Name}}` | Settings → Your name |
| `{{Role}}` | Subject line (explicit "role: X" pattern) — otherwise blank. Never assumed from a global default |
| `{{Time}}` | — (always blank) |
| `{{Date}}` | — (always blank) |
| `{{Link}}`, `{{Interviewer}}`, … | — (always blank) |

### Free tier

- **User-created replies:** the first **10** are free.
- **Built-in templates:** always free — never count toward the limit.
- An unlimited paid plan is on the roadmap (Weeks 11–12), not in this build.

## Privacy & permissions

The extension never leaves your machine:

- It reads **only** the compose body, **To** and **Subject** fields of the
  Gmail windows you're using, plus your own settings and replies.
- No data is transmitted to any server; there is no analytics, no network calls,
  no remote content.
- Permissions are deliberately minimal: `storage` (save your replies) and a
  host permission for `mail.google.com` (the page the content script runs on).
- A published privacy policy is required before the Chrome Web Store
  submission (roadmap Week 5).

## Roadmap status

| Weeks | Deliverable | Status |
|-------|-------------|--------|
| 1 | Talk to recruiters | ⏳ Done / in progress (pre-MVP) |
| 2 | Popup: add / edit / delete + insert via shortcut | ✅ Shipped |
| 3 | Auto-fill + missed-blank warning + 10 templates | ✅ Shipped |
| 4 | Beta with 5 recruiters | ⬜ Pending |
| 5 | Privacy policy, screenshots, demo, store submission | ⬜ Pending |
| 6 | Launch | ⬜ Pending |
| 7–10 | Follow-up reminders | ⬜ Pending |
| 11–12 | Paid plan (₹199/mo, Razorpay or Dodo) | ⬜ Pending |

## Development

```bash
# Syntax checks (no build step)
node --check content.js
node --check background.js
node --check popup.js
```

Then load unpacked (see *Load the extension*). The extension is intentionally
dependency-free — no npm, no bundler, no build step.

Icons were generated with ImageMagick (`convert`); they are plain PNGs in
`icons/`.

## License

For internal use between employers and their recruiters; see the roadmap for
the product framing. Not affiliated with Google.
