import { h } from './dom.js';

// Wordmark tipográfico: "bookly" + ponto dourado. O texto acessível é "BOOKLY".
export function Wordmark({ size = 'md' } = {}) {
  return h(
    'span',
    { class: size === 'lg' ? 'wordmark wordmark--lg' : 'wordmark' },
    h('span', { class: 'visually-hidden' }, 'BOOKLY'),
    h('span', { 'aria-hidden': 'true' }, 'bookly'),
    h('span', { class: 'wordmark__dot', 'aria-hidden': 'true' })
  );
}
