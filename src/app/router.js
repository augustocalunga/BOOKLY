// Router por hash (#/biblioteca). Funciona em qualquer servidor estático e em
// WebViews, sem configuração de reescrita de URLs. Por isso, links internos de
// âncora (href="#secção") não são usados na aplicação.

export function createRouter({ routes, notFound, onNavigate }) {
  const byPath = new Map(routes.map((route) => [route.path, route]));

  function currentPath() {
    const raw = window.location.hash.replace(/^#/, '').split('?')[0];
    const path = raw.length > 1 ? raw.replace(/\/+$/, '') : raw;
    return path || '/';
  }

  function resolve() {
    const route = byPath.get(currentPath()) || notFound;
    onNavigate(route);
  }

  return {
    start() {
      window.addEventListener('hashchange', resolve);
      resolve();
    }
  };
}
