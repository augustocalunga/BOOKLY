import { h } from '../components/dom.js';
import { PageHeader } from '../components/page-header.js';
import { Section } from '../components/section.js';
import { EmptyState } from '../components/empty-state.js';
import { icon } from '../components/icons.js';
import { APP } from '../app/config.js';

const SHORTCUTS = [
  { href: '#/biblioteca', label: 'Minha biblioteca', icon: 'library' },
  { href: '#/audiolivros', label: 'Audiolivros', icon: 'headphones' },
  { href: '#/estatisticas', label: 'Estatísticas', icon: 'bar-chart' }
];

export function renderHome() {
  return h(
    'div',
    { class: 'page page--home' },
    PageHeader({ title: 'Início', description: APP.slogan }),
    h(
      'div',
      { class: 'dashboard-grid' },
      Section({
        title: 'Continuar a ler',
        wide: true,
        children: EmptyState({
          title: 'Ainda não há livros em leitura',
          text: 'Quando a importação estiver disponível, o último livro que abrires aparece aqui.'
        })
      }),
      Section({
        title: 'Adicionados recentemente',
        children: EmptyState({
          title: 'Biblioteca vazia',
          text: 'A importação de PDF, EPUB e TXT ainda não existe nesta versão.'
        })
      }),
      Section({
        title: 'Favoritos',
        children: EmptyState({
          title: 'Sem favoritos',
          text: 'Os livros que marcares como favoritos ficam reunidos aqui.'
        })
      }),
      Section({
        title: 'Resumo da actividade',
        children: EmptyState({
          title: 'Sem actividade registada',
          text: 'O tempo de leitura e de audição aparece aqui quando começares a ler.'
        })
      }),
      Section({
        title: 'Atalhos',
        children: h(
          'ul',
          { class: 'shortcut-list' },
          SHORTCUTS.map((item) =>
            h(
              'li',
              null,
              h('a', { class: 'shortcut', href: item.href }, h('span', { class: 'shortcut__icon' }, icon(item.icon)), item.label)
            )
          )
        )
      })
    )
  );
}
