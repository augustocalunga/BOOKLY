import { h } from './dom.js';

let counter = 0;

export function Section({ title, wide = false, children }) {
  const id = `section-${++counter}`;
  return h(
    'section',
    { class: wide ? 'section section--wide' : 'section', 'aria-labelledby': id },
    h('h2', { class: 'section__title', id }, title),
    children
  );
}
