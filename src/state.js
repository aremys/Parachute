// State: one watch per person. Telegram chats get "tg:<chatId>", website visitors get "web:<id>".
import fs from 'node:fs';

const FILE = new URL('../state.json', import.meta.url);
export const MAX_WATCHES = 25;
export const WATCH_TTL_MS = 3 * 60 * 60 * 1000; // a watch ends after 3 hours
export const FIRED_TTL_MS = 2 * 60 * 60 * 1000; // a fired watch is kept for 2 hours so its result can be seen

const blankWatch = (id, chatId = null) => ({ id, chatId, armed: null, fired: null, latest: null, history: [], health: null, streak: 0 });

export const state = (() => {
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (s.watches) return { watches: s.watches, log: s.log || [] };
  } catch {
    /* fresh start */
  }
  return { watches: {}, log: [] };
})();

export function save() {
  try {
    fs.writeFileSync(FILE, JSON.stringify(state));
  } catch {
    /* disk is optional */
  }
}

export function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  state.log.unshift(line);
  state.log = state.log.slice(0, 80);
}

export const getWatch = (id) => state.watches[id] || null;
export const allWatches = () => Object.values(state.watches);
export const activeCount = () => allWatches().filter((w) => w.armed && !w.fired).length;

export function newWatch(id, chatId = null) {
  if (!state.watches[id] && activeCount() >= MAX_WATCHES) {
    throw new Error('Parachute is watching as many tokens as it can right now. Try again in a few minutes.');
  }
  state.watches[id] = blankWatch(id, chatId);
  return state.watches[id];
}

export function removeWatch(id) {
  delete state.watches[id];
  save();
}

// Drop watches that ran too long or fired a while ago.
export function sweep() {
  const now = Date.now();
  for (const w of allWatches()) {
    const armedAt = w.armed ? Date.parse(w.armed.at) : 0;
    const firedAt = w.fired ? Date.parse(w.fired.at) : 0;
    if ((w.fired && now - firedAt > FIRED_TTL_MS) || (!w.fired && w.armed && now - armedAt > WATCH_TTL_MS) || (!w.armed && !w.fired)) {
      delete state.watches[w.id];
    }
  }
}
