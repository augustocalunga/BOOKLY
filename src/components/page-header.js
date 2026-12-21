import { h } from './dom.js';

export function PageHeader({ title, description }) {
  return h(
    'header',
    { class: 'page-header' },
    h('h1', { class: 'page-header__title', tabindex: '-1' }, title),
    description ? h('p', { class: 'page-header__text' }, description) : null
  );
}
