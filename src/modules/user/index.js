import { STORAGE } from '../../app/config.js';
import { readJSON, writeJSON, removeKey } from '../../services/storage.js';

// Nome do utilizador: guardado em LocalStorage (chave userKey, JSON { name }).
// Se o LocalStorage estiver indisponível (modo privado), o nome vive apenas em
// memória durante a sessão — a saudação continua a funcionar, mas é pedido de
// novo no acesso seguinte. Estrutura pronta para a edição futura nas Definições.

let memoryName = null;

function normalize(value) {
  return typeof value === 'string' ? value.trim() : '';
}

export function getUserName() {
  const stored = readJSON(STORAGE.userKey, null);
  const name = stored && typeof stored === 'object' ? normalize(stored.name) : '';
  return name || memoryName;
}

export function hasUserName() {
  return Boolean(getUserName());
}

export function saveUserName(name) {
  const clean = normalize(name);
  memoryName = clean || null;
  return clean ? writeJSON(STORAGE.userKey, { name: clean }) : false;
}

export function clearUserName() {
  memoryName = null;
  return removeKey(STORAGE.userKey);
}
