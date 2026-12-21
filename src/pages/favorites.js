import { PlannedPage } from '../components/planned-page.js';

export function renderFavorites() {
  return PlannedPage({
    title: 'Favoritos e marcadores',
    description: 'Livros favoritos e posições guardadas dentro dos livros.',
    emptyTitle: 'Nada guardado ainda',
    emptyText: 'Favoritos e marcadores dependem da biblioteca e do leitor, que ainda não existem nesta versão.'
  });
}
