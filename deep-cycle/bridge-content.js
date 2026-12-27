/* Runs on the Deep Work Tasks page and passes messages between it and the extension.
   It decides nothing: the background checks where each message came from. */
(() => {
  globalThis.deepCycleStop?.(); // a copy left by an earlier version of the extension

  const toPage = (messages) => {
    for (const m of messages || []) window.postMessage({ ...m, source: 'deep-cycle' }, window.location.origin);
  };
  const ask = async (type, data) => {
    try {
      toPage((await chrome.runtime.sendMessage({ bridge: type, data }))?.post);
    } catch { /* the extension was reloaded; a fresh copy of this script takes over */ }
  };
  const fromPage = (event) => {
    if (event.source !== window || event.origin !== window.location.origin || event.data?.source !== 'deep-work-tasks') return;
    ask(String(event.data.type), event.data);
  };
  const fromExtension = (message, sender) => {
    if (sender.id === chrome.runtime.id && Array.isArray(message?.post)) toPage(message.post);
  };

  window.addEventListener('message', fromPage);
  chrome.runtime.onMessage.addListener(fromExtension);
  globalThis.deepCycleStop = () => {
    window.removeEventListener('message', fromPage);
    try { chrome.runtime.onMessage.removeListener(fromExtension); } catch { /* old context */ }
  };
  ask('ping'); // answered only for the configured app, so other pages hear nothing
})();
