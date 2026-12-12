import fs from "fs";
import path from "path";

const FILE = path.resolve("data", "betako", "state.json");

export function loadState() {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    return {};
  }
}

export function saveState(state) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(state, null, 2));
}

export function update(cpf, patch) {
  const state = loadState();
  state[cpf] = { ...(state[cpf] ?? {}), ...patch, updatedAt: new Date().toISOString() };
  saveState(state);
  return state[cpf];
}

export function all() {
  return Object.entries(loadState()).map(([cpf, v]) => ({ cpf, ...v }));
}
