/**
 * Normaliza texto para pesquisa/comparação (títulos e autores).
 * - minúsculas
 * - remove diacríticos (acentos)
 * - trim
 * - colapsa espaços consecutivos num único espaço
 * Não remove palavras nem altera arbitrariamente a pontuação.
 */
export function normalizeText(value) {
  if (value == null) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/\s+/g, ' ');
}

export function normalizeTitle(value) {
  return normalizeText(value);
}

export function normalizeAuthor(value) {
  return normalizeText(value);
}
