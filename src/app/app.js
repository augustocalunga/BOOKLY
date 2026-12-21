import { createRouter } from './router.js';
import { createShell } from './shell.js';
import { ROUTES, NOT_FOUND_ROUTE } from './routes.js';
import { initPersonalization } from '../modules/personalization/index.js';

export function startApp(root) {
  // 1. Preferências (tema, idioma) aplicadas antes de desenhar a interface.
  initPersonalization();

  // 2. Estrutura base da aplicação.
  const shell = createShell(root, ROUTES);

  // 3. Navegação: cada mudança de hash desenha a página correspondente.
  createRouter({
    routes: ROUTES,
    notFound: NOT_FOUND_ROUTE,
    onNavigate: (route) => shell.show(route)
  }).start();
}
