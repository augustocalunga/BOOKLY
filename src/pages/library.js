import { PlannedPage } from '../components/planned-page.js';

export function renderLibrary() {
  return PlannedPage({
    title: 'Minha biblioteca',
    description: 'Todos os teus livros num só lugar.',
    emptyTitle: 'A biblioteca está vazia',
    emptyText: 'A importação de PDF, EPUB e TXT ainda não existe nesta versão.'
  });
}
