import { renderHome } from '../pages/home.js';
import { renderLibrary } from '../pages/library.js';
import { renderAudiobooks } from '../pages/audiobooks.js';
import { renderFavorites } from '../pages/favorites.js';
import { renderStats } from '../pages/stats.js';
import { renderSettings } from '../pages/settings.js';
import { renderNotFound } from '../pages/not-found.js';

// Fonte única das rotas e da navegação.
// nav: onde a rota aparece ('sidebar' = desktop, 'bottom' = barra inferior mobile).
export const ROUTES = Object.freeze([
  { id: 'home', path: '/', title: 'Início', label: 'Início', icon: 'home', nav: ['sidebar', 'bottom'], render: renderHome },
  { id: 'library', path: '/biblioteca', title: 'Minha biblioteca', label: 'Biblioteca', sidebarLabel: 'Minha biblioteca', icon: 'library', nav: ['sidebar', 'bottom'], render: renderLibrary },
  { id: 'audiobooks', path: '/audiolivros', title: 'Audiolivros', label: 'Audiolivros', icon: 'headphones', nav: ['sidebar', 'bottom'], render: renderAudiobooks },
  { id: 'favorites', path: '/favoritos', title: 'Favoritos e marcadores', label: 'Favoritos', sidebarLabel: 'Favoritos e marcadores', icon: 'star', nav: ['sidebar', 'bottom'], render: renderFavorites },
  { id: 'stats', path: '/estatisticas', title: 'Estatísticas', label: 'Estatísticas', icon: 'bar-chart', nav: ['sidebar'], render: renderStats },
  { id: 'settings', path: '/definicoes', title: 'Definições', label: 'Definições', icon: 'sliders', nav: ['sidebar', 'bottom'], render: renderSettings }
]);

export const NOT_FOUND_ROUTE = Object.freeze({
  id: 'not-found',
  path: '*',
  title: 'Página não encontrada',
  render: renderNotFound
});
