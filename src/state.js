import fs from 'node:fs';

const FILE = new URL('../state.json', import.meta.url);

const empty = () => ({ armed: null, fired: null, history: [], latest: null, health: null, log: [] });

export const state = (() => {
  try {
    return { ...empty(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  } catch {
    return empty();
  }
})();

export function save() {
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
}

export function log(msg) {
  const line = `${new Date().toISOString()} ${msg}`;
  console.log(line);
  state.log.unshift(line);
  state.log = state.log.slice(0, 50);
}

export function reset() {
  Object.assign(state, empty());
  save();
}
