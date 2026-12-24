import { createRouter } from './router.js';
import { createShell } from './shell.js';
import { ROUTES, NOT_FOUND_ROUTE } from './routes.js';
import { initPersonalization } from '../modules/personalization/index.js';
import { hasUserName } from '../modules/user/index.js';
import { renderWelcome } from '../pages/welcome.js';

export function startApp(root) {
  // 1. Preferências (tema, idioma) aplicadas antes de desenhar a interface.
  initPersonalization();

  // 2. Estrutura base e navegação. "announce" move o foco para o título da
  //    página quando o arranque vem do ecrã de boas-vindas, para que os
  //    leitores de ecrã anunciem a saudação com o nome.
  const boot = ({ announce = false } = {}) => {
    const shell = createShell(root, ROUTES);

    createRouter({
      routes: ROUTES,
      notFound: NOT_FOUND_ROUTE,
      onNavigate: (route) => shell.show(route)
    }).start();

    if (announce) {
      const heading = root.querySelector('h1');
      if (heading) heading.focus({ preventScroll: true });
    }
  };

  // 3. Primeiro acesso: pedir o nome antes de mostrar a aplicação.
  //    Nos acessos seguintes o nome já está guardado e nunca é pedido de novo.
  if (hasUserName()) boot();
  else renderWelcome(root, () => boot({ announce: true }));
}
