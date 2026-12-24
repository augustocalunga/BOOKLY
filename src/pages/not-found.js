import { h } from '../components/dom.js';
import { PageHeader } from '../components/page-header.js';

export function renderNotFound() {
  return h(
    'div',
    { class: 'page' },
    PageHeader({ title: 'Página não encontrada', description: 'O endereço que abriste não existe no bookly.' }),
    h('a', { class: 'back-link', href: '#/' }, 'Voltar ao Início')
  );
}
