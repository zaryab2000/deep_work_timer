import { localIso, MINUTE } from './core.js';

const API = 'https://api.notion.com/v1';
const VERSION = '2026-03-11';

async function call(token, method, path, body) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Notion-Version': VERSION,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const hints = {
      401: 'Notion rejected the token. Paste it again in Settings.',
      403: 'The token lacks permission. Turn on read, insert and update content for the integration.',
      404: 'Notion cannot see the database. Open it, choose ••• > Connections, and add your integration.',
    };
    const error = new Error(hints[res.status] || data.message || `Notion returned ${res.status}.`);
    error.status = res.status;
    throw error;
  }
  return data;
}

/** Accepts a data source ID, a database ID or a database URL; returns the data source ID. */
export async function resolveSource(token, input) {
  const path = String(input).split('?')[0];
  const found = path.match(/[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}/gi);
  if (!found) throw new Error('That does not look like a Notion database link or ID.');
  const id = found.at(-1);
  try {
    await call(token, 'GET', `/data_sources/${id}`);
    return id;
  } catch (error) {
    if (error.status !== 404 && error.status !== 400) throw error;
    const db = await call(token, 'GET', `/databases/${id}`);
    const source = db.data_sources?.[0]?.id;
    if (!source) throw error;
    return source;
  }
}

const text = (content) => ({ rich_text: content ? [{ text: { content: content.slice(0, 2000) } }] : [] });

export function properties(s) {
  return {
    Task: { title: [{ text: { content: (s.task || 'Untitled focus').slice(0, 2000) } }] },
    Date: { date: { start: localIso(s.startedAt), end: localIso(s.endedAt) } },
    Tag: { select: { name: s.tag } },
    Outcome: { select: { name: s.outcome } },
    'Got done': text(s.note),
    'Focus minutes': { number: Math.round(s.focusMs / MINUTE) },
    'Planned minutes': { number: s.plannedMin },
    Pauses: { number: s.pauses },
    'Blocked attempts': { number: s.attempts },
    'Full cycle': { checkbox: s.full },
    Flow: { checkbox: s.flow },
    'Session ID': text(s.id),
  };
}

/** Creates the row, or updates it if this cycle is already there. Returns the page ID. */
export async function pushSession(token, source, session) {
  let pageId = session.notionPageId;
  if (!pageId) {
    // A request can succeed and still time out, so look before creating.
    const found = await call(token, 'POST', `/data_sources/${source}/query`, {
      filter: { property: 'Session ID', rich_text: { equals: session.id } },
      page_size: 1,
    });
    pageId = found.results?.[0]?.id;
  }
  if (pageId) {
    await call(token, 'PATCH', `/pages/${pageId}`, { properties: properties(session) });
    return pageId;
  }
  const page = await call(token, 'POST', '/pages', {
    parent: { type: 'data_source_id', data_source_id: source },
    properties: properties(session),
  });
  return page.id;
}
