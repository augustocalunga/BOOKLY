import { h } from './dom.js';
import { PageHeader } from './page-header.js';
import { EmptyState } from './empty-state.js';

// Página ainda sem funcionalidade: título, descrição e um estado vazio honesto.
export function PlannedPage({ title, description, emptyTitle, emptyText }) {
  return h(
    'div',
    { class: 'page' },
    PageHeader({ title, description }),
    EmptyState({ title: emptyTitle, text: emptyText })
  );
}
