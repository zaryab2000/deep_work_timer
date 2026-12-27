import { MINUTE, clock } from './lib/core.js';
import { $, read, send, paintMinutes } from './lib/ui.js';

let target = null;
try {
  const url = new URL(location.hash.slice(1));
  if (['http:', 'https:'].includes(url.protocol)) target = url;
} catch { /* opened without an address */ }
const host = target?.hostname.replace(/^www\./, '') || 'This site';

if (window.top !== window) throw new Error('Deep Cycle does not run inside frames.');

let data = await read();

// Count a real visit once: not tabs that were already open, and not reloads.
if (!location.search.includes('swept') && !history.state?.counted) {
  history.replaceState({ counted: true }, '');
  send('attempt');
}

function render() {
  const { state, settings } = data;
  const blocking = state.phase === 'focus' || (state.phase === 'paused' && settings.blockWhilePaused);
  document.body.dataset.phase = state.phase === 'idle' ? 'idle' : state.phase;
  $('#title').textContent = blocking ? `${host} can wait` : `${host} is open again`;
  $('#task').textContent = blocking && state.session ? `You are working on: ${state.session.task || state.session.tag}` : '';
  $('#clock').hidden = $('#grid').hidden = state.phase === 'idle';
  $('#go').textContent = blocking ? 'Go back to work' : `Continue to ${host}`;
  $('#go').hidden = !blocking && !target;
  $('#go').onclick = async () => {
    if (!blocking) return location.replace(target.href);
    if (history.length > 1) return history.back();
    const tab = await chrome.tabs.getCurrent();
    chrome.tabs.remove(tab.id);
  };
  paint();
}

function paint() {
  const { state } = data;
  if (state.phase === 'idle') return;
  const left = state.phase === 'paused' ? state.remainingMs : Math.max(0, state.endsAt - Date.now());
  const total = state.phase === 'break' ? state.breakMin : state.session.plannedMin;
  $('#clock').textContent = clock(left);
  paintMinutes($('#grid'), total, total * MINUTE - left);
}

chrome.storage.onChanged.addListener(async () => { data = await read(); render(); });
render();
setInterval(paint, 500);
