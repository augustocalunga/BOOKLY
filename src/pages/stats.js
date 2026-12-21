import { PlannedPage } from '../components/planned-page.js';

export function renderStats() {
  return PlannedPage({
    title: 'Estatísticas',
    description: 'O teu tempo de leitura e de audição, sem pressão.',
    emptyTitle: 'Sem dados ainda',
    emptyText: 'As estatísticas aparecem quando começares a ler.'
  });
}
