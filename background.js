// Recruiter Smart Replies — background service worker (Manifest V3)
// Seeds the 10 default recruiting templates on first install and keeps the
// free-reply limit in sync. No network calls: the first version is local-only.

const STORAGE_KEY = 'rsr_state';

// The 10 recruiting templates shipped with the extension. Bodies use
// {{Placeholder}} tokens that the content script auto-fills and warns about.
const DEFAULT_TEMPLATES = [
  {
    shortcut: 'invite',
    title: 'Interview invitation',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'Thank you for applying for the {{Role}} position at {{Company}}. ' +
      "We'd like to invite you to an interview on {{Date}} at {{Time}}.\n\n" +
      'Please confirm your availability here: {{Link}}\n\n' +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'confirm',
    title: 'Interview confirmation',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'This confirms your interview for the {{Role}} role on {{Date}} at {{Time}}. ' +
      'Your interviewer will be {{Interviewer}}.\n\n' +
      'Join here: {{Link}}\n\n' +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'reject',
    title: 'Polite rejection',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'Thank you for your interest in the {{Role}} position at {{Company}}. ' +
      "After careful review we've decided to move forward with other candidates at this time. " +
      "We'll keep your profile on file for future openings.\n\n" +
      'Wishing you the best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'offer',
    title: 'Offer letter sent',
    body:
      'Hi {{Candidate Name}},\n\n' +
      "We're delighted to offer you the {{Role}} position at {{Company}}! " +
      'Your offer details and next steps are attached. ' +
      "Please review and let us know if you have any questions.\n\n" +
      'Congratulations!\n{{Recruiter Name}}'
  },
  {
    shortcut: 'followup',
    title: 'Follow-up (no response)',
    body:
      'Hi {{Candidate Name}},\n\n' +
      "I'm following up about the {{Role}} opportunity at {{Company}}. " +
      "We'd love to hear back from you about next steps. " +
      "Let me know if you need anything from my side.\n\n" +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'screen',
    title: 'Screening call',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'Thanks for your application for the {{Role}} role. ' +
      "We'd like to schedule a 15-minute screening call on {{Date}} at {{Time}}. " +
      'Here is the link: {{Link}}\n\n' +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'thankyou',
    title: 'Thank you (post-interview)',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'Thank you for taking the time to interview for the {{Role}} position on {{Date}}. ' +
      "We appreciated learning about your experience and will be in touch with next steps soon.\n\n" +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'assessment',
    title: 'Assessment task',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'As the next step for the {{Role}} role, we would like you to complete a short ' +
      'assessment by {{Date}}. You will find the details here: {{Link}}\n\n' +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'reschedule',
    title: 'Reschedule interview',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'Due to a scheduling conflict we need to reschedule your {{Role}} interview ' +
      'originally planned for {{Date}} at {{Time}}. Could you share a few times that work for you? ' +
      'New link: {{Link}}\n\n' +
      'Best,\n{{Recruiter Name}}'
  },
  {
    shortcut: 'onboard',
    title: 'Welcome / onboarding',
    body:
      'Hi {{Candidate Name}},\n\n' +
      'Welcome to {{Company}}! We are thrilled to have you join as our new {{Role}}. ' +
      'Your onboarding begins on {{Date}}. Here is your starter guide: {{Link}}\n\n' +
      'Best,\n{{Recruiter Name}}'
  }
];

// Free tier: 10 saved replies free, then a paid plan unlocks unlimited.
// v1 ships the free tier only (no payment integration yet).
const FREE_REPLY_LIMIT = 10;

function buildSeedState() {
  const replies = DEFAULT_TEMPLATES.map((t, i) => ({
    id: 'seed-' + i,
    shortcut: t.shortcut,
    title: t.title,
    body: t.body,
    seed: true,
    createdAt: Date.now()
  }));
  return {
    replies,
    settings: { company: '', role: '', recruiterName: '' },
    freeLimit: FREE_REPLY_LIMIT,
    installedAt: Date.now()
  };
}

function normalizeState(state) {
  if (!state || !Array.isArray(state.replies)) return buildSeedState();
  if (!state.settings) state.settings = { company: '', role: '', recruiterName: '' };
  if (typeof state.freeLimit !== 'number') state.freeLimit = FREE_REPLY_LIMIT;
  return state;
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const existing = await chrome.storage.local.get(STORAGE_KEY);
  if (details.reason === 'install' || !existing[STORAGE_KEY]) {
    await chrome.storage.local.set({ [STORAGE_KEY]: buildSeedState() });
  } else {
    // Keep any user data but make sure new fields exist.
    const normalized = normalizeState(existing[STORAGE_KEY]);
    await chrome.storage.local.set({ [STORAGE_KEY]: normalized });
  }
});
