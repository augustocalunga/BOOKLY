import { APP } from './config.js';
import { h } from '../components/dom.js';
import { Wordmark } from '../components/wordmark.js';
import { NavList, setActiveNav } from '../components/nav.js';
import { icon } from '../components/icons.js';

// Estrutura base: sidebar (desktop), barra superior e navegação inferior (mobile)
// e a área de conteúdo onde cada página é desenhada.
export function createShell(root, routes) {
  const content = h('div', { class: 'app-main__inner' });
  const main = h('main', { id: 'main', class: 'app-main', tabindex: '-1' }, content);

  const skipLink = h(
    'a',
    {
      class: 'skip-link',
      href: '#main',
      onclick: (event) => {
        event.preventDefault();
        main.focus();
      }
    },
    'Saltar para o conteúdo'
  );

  const brand = () =>
    h('a', { class: 'brand-link', href: '#/', 'aria-label': `${APP.name} — Início` }, Wordmark());

  const sidebar = h(
    'aside',
    { class: 'sidebar' },
    brand(),
    h('nav', { 'aria-label': 'Navegação lateral' }, NavList(routes, 'sidebar'))
  );
  const settingsAction = h(
    'a',
    {
      class: 'topbar__action',
      href: '#/definicoes',
      'aria-label': 'Definições'
    },
    icon('settings', 24)
  );

  const topbar = h('header', { class: 'topbar' }, brand(), settingsAction);
  const bottomNav = h('nav', { class: 'bottom-nav', 'aria-label': 'Navegação inferior' }, NavList(routes, 'bottom'));

  root.replaceChildren(
    h('div', { class: 'app-shell' }, skipLink, sidebar, h('div', { class: 'app-body' }, topbar, main), bottomNav)
  );

  let firstRender = true;

  return {
    show(route) {
      content.replaceChildren(route.render());
      setActiveNav(root, route.id);
      document.title = route.id === 'home' ? APP.name : `${route.title} · ${APP.name}`;
      window.scrollTo(0, 0);

      // Após a primeira página, move o foco para o título (leitores de ecrã e teclado).
      if (!firstRender) {
        const heading = content.querySelector('h1');
        if (heading) heading.focus({ preventScroll: true });
      }
      firstRender = false;
    }
  };
}
