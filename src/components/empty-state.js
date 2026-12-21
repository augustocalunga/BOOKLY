import { h } from './dom.js';

// Estado vazio: explica o que acontece e porquê. Sem botões que não fazem nada.
export function EmptyState({ title, text }) {
  return h(
    'div',
    { class: 'empty-state' },
    h('h3', { class: 'empty-state__title' }, title),
    h('p', { class: 'empty-state__text' }, text)
  );
}
