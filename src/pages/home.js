import { h } from '../components/dom.js';
import { PageHeader } from '../components/page-header.js';
import { Section } from '../components/section.js';
import { EmptyState } from '../components/empty-state.js';
import { icon } from '../components/icons.js';
import { APP } from '../app/config.js';
import { getUserName } from '../modules/user/index.js';

const SHORTCUTS = [
  { href: '#/biblioteca', label: 'Minha biblioteca', icon: 'library' },
  { href: '#/audiolivros', label: 'Audiolivros', icon: 'headphones' },
  { href: '#/estatisticas', label: 'Estatísticas', icon: 'bar-chart' }
];

// Limites horários da saudação (hora local do dispositivo):
//   05:00–11:59 → Bom dia
//   12:00–17:59 → Boa tarde
//   18:00–04:59 → Boa noite
function greeting() {
  const hour = new Date().getHours();
  let periodo;
  if (hour >= 5 && hour < 12) periodo = 'Bom dia';
  else if (hour >= 12 && hour < 18) periodo = 'Boa tarde';
  else periodo = 'Boa noite';

  const nome = getUserName();
  return nome ? `${periodo}, ${nome}!` : `${periodo}!`;
}

export function renderHome() {
  const title = greeting();

  return h(
    'div',
    { class: 'page page--home' },
    PageHeader({ title, description: APP.slogan }),
    h(
      'div',
      { class: 'dashboard-grid' },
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
