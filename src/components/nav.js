import { h } from './dom.js';
import { icon } from './icons.js';

// variant: 'sidebar' (desktop) ou 'bottom' (mobile). Só mostra as rotas com essa variante.
export function NavList(routes, variant) {
  const items = routes
    .filter((route) => route.nav.includes(variant))
    .map((route) => {
      const label = variant === 'sidebar' ? route.sidebarLabel || route.label : route.label;
      return h(
        'li',
        null,
        h(
          'a',
          { class: 'nav-link', href: `#${route.path}`, 'data-route': route.id },
          h('span', { class: 'nav-link__icon' }, icon(route.icon, variant === 'bottom' ? 24 : 22)),
          h('span', { class: 'nav-link__label' }, label)
        )
      );
    });
  return h('ul', { class: 'nav-list' }, items);
}

export function setActiveNav(root, routeId) {
  for (const link of root.querySelectorAll('.nav-link')) {
    if (link.dataset.route === routeId) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
}
