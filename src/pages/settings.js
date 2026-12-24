import { h } from '../components/dom.js';
import { PageHeader } from '../components/page-header.js';
import { Section } from '../components/section.js';
import { APP } from '../app/config.js';
import { isLocalStorageAvailable } from '../services/storage.js';
import { openDatabase } from '../services/db.js';
import { getUserName } from '../modules/user/index.js';

const THEME_NAMES = { classic: 'Classic', play: 'Play', night: 'Night' };
const MARKS = { ok: '✓', error: '✕', pending: '…' };

function setStatus(element, state, text) {
  element.className = `status status--${state}`;
  element.replaceChildren(h('span', { class: 'status__mark', 'aria-hidden': 'true' }, MARKS[state]), text);
}

function row(label, valueNode) {
  return h('div', { class: 'status-list__row' }, h('dt', { class: 'status-list__label' }, label), h('dd', { class: 'status-list__value' }, valueNode));
}

export function renderSettings() {
  const localStorageStatus = h('span');
  const indexedDbStatus = h('span', { 'aria-live': 'polite' });

  const hasLocalStorage = isLocalStorageAvailable();
  setStatus(localStorageStatus, hasLocalStorage ? 'ok' : 'error', hasLocalStorage ? 'Disponível' : 'Indisponível');
  setStatus(indexedDbStatus, 'pending', 'A verificar');
  openDatabase()
    .then(() => setStatus(indexedDbStatus, 'ok', 'Disponível'))
    .catch(() => setStatus(indexedDbStatus, 'error', 'Indisponível'));

  const theme = document.documentElement.dataset.theme;

  const nomeUtilizador = getUserName();

  return h(
    'div',
    { class: 'page' },
    PageHeader({ title: 'Definições', description: 'As opções de personalização chegam com o módulo de personalização.' }),
    Section({
      title: 'Perfil',
      children: [
        h(
          'dl',
          { class: 'status-list' },
          row('Nome', nomeUtilizador || 'Não definido')
        ),
        h('p', { class: 'page-note' }, 'O nome é pedido no primeiro acesso e usado na saudação do ecrã inicial. A possibilidade de alterar o nome chega numa versão futura.')
      ]
    }),
    Section({
      title: 'Diagnóstico',
      children: [
        h(
          'dl',
          { class: 'status-list' },
          row('Armazenamento de preferências (LocalStorage)', localStorageStatus),
          row('Armazenamento de livros (IndexedDB)', indexedDbStatus),
          row('Tema activo', THEME_NAMES[theme] || theme),
          row('Versão', APP.version)
        ),
        h('p', { class: 'page-note' }, 'Esta informação serve para confirmar que o dispositivo suporta o armazenamento local que o bookly vai usar.')
      ]
    })
  );
}
