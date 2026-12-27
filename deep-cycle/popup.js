import { TAGS, MINUTE, clock, duration, dayKey, matchSite, normaliseSite, summarise } from './lib/core.js';
import { $, el, read, send, choices, chosen, paintMinutes } from './lib/ui.js';

if (location.search.includes('window')) document.body.classList.add('window');

let data = await read();
let checking = false;
let shownReview = null;

const draft = () => chrome.storage.local.set({ draft: {
  task: $('#task').value, tag: chosen('tag'), note: $('#note').value, noteFor: data.state.reviewId,
} });

function fillForms() {
  const { settings, sessions } = data;
  const last = sessions.at(-1);
  $('#task').value = data.draft.task ?? '';
  choices($('#tags'), 'tag', TAGS.map((t) => [t, t]), data.draft.tag || last?.tag || 'Code');
  const lengths = [...new Set([25, 45, 50, 60, settings.focusMin])].sort((a, b) => a - b);
  choices($('#lengths'), 'length', lengths.map((m) => [m, `${m} min`]), settings.focusMin);
  choices($('#outcomes'), 'outcome', [['Done', 'Done'], ['Partial', 'Partly'], ['Drifted', 'Drifted']]);
  if (data.draft.noteFor && data.draft.noteFor === data.state.reviewId) $('#note').value = data.draft.note;
}

function render() {
  const { state, settings, sessions, sync } = data;
  const reviewing = sessions.find((s) => s.id === state.reviewId);
  const active = state.phase === 'focus' || state.phase === 'paused';
  document.body.dataset.phase = state.phase;
  $('#review').hidden = !reviewing;
  $('#setup').hidden = state.phase !== 'idle' || Boolean(reviewing);
  $('#running').hidden = !active;
  $('#break').hidden = state.phase !== 'break';

  if (state.reviewId !== shownReview) {
    if (shownReview !== null) {
      $('#note').value = '';
      for (const r of document.querySelectorAll('input[name=outcome]')) r.checked = false;
    }
    shownReview = state.reviewId;
  }
  if (reviewing) {
    const minutes = duration(reviewing.focusMs);
    $('#review-title').textContent = `${minutes} done. What did you get done?`;
  }

  const todays = sessions.filter((s) => dayKey(s.startedAt) === dayKey(Date.now()));
  const t = summarise(todays);
  $('#today').textContent = t.sessions
    ? `Today: ${duration(t.focusMs)} focused, ${t.cycles} full ${t.cycles === 1 ? 'cycle' : 'cycles'}, ${t.flow} in flow`
    : 'No cycles yet today.';
  $('#blocks').replaceChildren(...todays.map((s) => {
    const b = el('i', { title: `${s.task || 'Untitled'}: ${duration(s.focusMs)}`, className: s.full ? '' : 'cut' });
    b.style.flex = `0 1 ${Math.min(60, s.focusMs / MINUTE)}px`;
    return b;
  }));

  if (active) {
    $('#current').textContent = `${state.session.tag}: ${state.session.task || 'Untitled focus'}`;
    $('#reason').textContent = state.pauseReason || 'Paused. Sites are open until you resume.';
    if (state.phase === 'paused' && settings.blockWhilePaused && !state.pauseReason) $('#reason').textContent = 'Paused. Sites stay blocked.';
    $('#reason').hidden = state.phase !== 'paused';
    $('#toggle').textContent = state.phase === 'paused' ? 'Resume' : 'Pause';
    const sites = settings.blocklist.length;
    const s = state.session;
    $('#meta').textContent = `Cycle ${todays.length + 1} today. ${sites} ${sites === 1 ? 'site' : 'sites'} on your block list. ${s.pauses} ${s.pauses === 1 ? 'pause' : 'pauses'}, ${s.attempts} blocked ${s.attempts === 1 ? 'visit' : 'visits'}.`;
  }

  const message = sync.error
    ? `Not synced to Notion: ${sync.error} Your log is saved here.`
    : !settings.notionToken && sessions.length ? 'Notion is not connected. Your log is saved in this browser.' : '';
  $('#sync').textContent = message;
  $('#sync').hidden = !message;
  paintClock();
}

function paintClock() {
  const { state } = data;
  if (state.phase === 'idle') return;
  const left = state.phase === 'paused' ? state.remainingMs : Math.max(0, state.endsAt - Date.now());
  const total = state.phase === 'break' ? state.breakMin : state.session.plannedMin;
  const isBreak = state.phase === 'break';
  $(isBreak ? '#break-clock' : '#clock').textContent = clock(left);
  paintMinutes($(isBreak ? '#break-grid' : '#grid'), total, total * MINUTE - left);
  // Alarms can run a few seconds late, so ask the background to close the cycle now.
  if (left === 0 && state.phase !== 'paused' && !checking) {
    checking = true;
    send('check').finally(() => { checking = false; });
  }
}

async function offerBlock() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.url || !/^https?:/.test(tab.url)) return;
  const site = normaliseSite(new URL(tab.url).hostname);
  if (!site || matchSite(tab.url, data.settings.blocklist)) return;
  const button = $('#block-site');
  button.textContent = `Add ${site} to block list`;
  button.hidden = false;
  button.onclick = async () => {
    await send('settings', { patch: { blocklist: [...data.settings.blocklist, site] } });
    button.hidden = true;
  };
}

const start = async (task, tag, minutes) => {
  await chrome.storage.local.set({ draft: { tag } });
  $('#task').value = '';
  await send('start', { task, tag, minutes });
};

$('#setup').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!$('#task').value.trim()) return $('#task').focus();
  start($('#task').value, chosen('tag'), Number(chosen('length')));
});
$('#setup').addEventListener('input', draft);
$('#review').addEventListener('input', draft);
$('#review').addEventListener('submit', async (e) => {
  e.preventDefault();
  await send('review', { id: data.state.reviewId, note: $('#note').value, outcome: chosen('outcome') });
  $('#note').value = '';
});
$('#skip').onclick = () => send('review', { id: data.state.reviewId });
$('#toggle').onclick = () => send(data.state.phase === 'paused' ? 'resume' : 'pause');
$('#finish').onclick = () => send('finish');
// Leaving the break saves whatever is in the note box.
const saveNote = async () => {
  if (data.state.reviewId) await send('review', { id: data.state.reviewId, note: $('#note').value, outcome: chosen('outcome') });
};
$('#new-task').onclick = async () => {
  await saveNote();
  await send('endBreak');
  $('#task').focus();
};
$('#again').onclick = async () => {
  const last = data.sessions.at(-1);
  await saveNote();
  start(last?.task || '', last?.tag || 'Code', data.settings.focusMin);
};

chrome.storage.onChanged.addListener(async () => { data = await read(); render(); });

await send('check');
data = await read();
fillForms();
render();
offerBlock();
if (!$('#setup').hidden) $('#task').focus();
setInterval(paintClock, 250);
