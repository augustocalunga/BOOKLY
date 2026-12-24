import { h } from './dom.js';

// Wordmark tipográfico: "bookly", todo em minúsculas, sem ponto dourado.
// O texto visível é também o texto acessível.
export function Wordmark({ size = 'md' } = {}) {
  return h('span', { class: size === 'lg' ? 'wordmark wordmark--lg' : 'wordmark' }, 'bookly');
}
