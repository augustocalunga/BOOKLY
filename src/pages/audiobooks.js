import { PlannedPage } from '../components/planned-page.js';

export function renderAudiobooks() {
  return PlannedPage({
    title: 'Audiolivros',
    description: 'Ouve os livros com a voz do teu dispositivo.',
    emptyTitle: 'Ainda não há audiolivros',
    emptyText: 'A leitura em voz alta depende da biblioteca e do leitor, que ainda não existem nesta versão.'
  });
}
