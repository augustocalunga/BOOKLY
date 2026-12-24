import { h } from '../components/dom.js';
import { Wordmark } from '../components/wordmark.js';
import { APP } from '../app/config.js';
import { saveUserName } from '../modules/user/index.js';

// Ecrã de boas-vindas: apresentado apenas no primeiro acesso.
// Pede o nome do utilizador, valida-o (não vazio, sem apenas espaços) e guarda-o
// no LocalStorage através do módulo user. Não há autenticação nem contas.
export function renderWelcome(root, onComplete) {
  const input = h('input', {
    id: 'welcome-name',
    type: 'text',
    class: 'welcome__input',
    placeholder: 'O teu nome',
    maxlength: '40',
    autocomplete: 'name',
    autocapitalize: 'words',
    spellcheck: 'false'
  });

  const error = h('p', { class: 'welcome__error', 'aria-live': 'polite' });
  const button = h(
    'button',
    { class: 'btn btn--primary', type: 'submit', disabled: true },
    'Começar'
  );

  function validate() {
    const value = input.value.trim();
    const valid = value.length > 0;
    button.disabled = !valid;
    if (!valid) {
      error.textContent = 'Escreve o teu nome para continuar.';
    } else {
      error.textContent = '';
    }
    return valid;
  }

  input.addEventListener('input', validate);

  const submit = (event) => {
    event.preventDefault();
    const valid = validate();
    if (!valid) {
      input.focus();
      return;
    }
    const name = input.value.trim();
    const ok = saveUserName(name);
    if (!ok) {
      error.textContent = 'Não foi possível guardar o nome neste dispositivo. Podes continuar, mas ser-te-á pedido de novo no próximo acesso.';
      // Mesmo sem armazenamento, permite avançar para não bloquear a app.
      setTimeout(() => {
        onComplete();
      }, 300);
      return;
    }
    onComplete();
  };

  const form = h(
    'form',
    { class: 'welcome__form', onsubmit: submit },
    h('p', { class: 'welcome__lead' }, 'Olá! Como te chamas?'),
    h('div', { class: 'welcome__field' }, h('label', { for: 'welcome-name', class: 'visually-hidden' }, 'Nome'), input),
    error,
    h('div', { class: 'welcome__actions' }, button)
  );

  root.replaceChildren(
    h('div', { class: 'welcome' },
      h('div', { class: 'welcome__card' },
        h('div', { class: 'welcome__brand' }, Wordmark({ size: 'lg' })),
        h('p', { class: 'welcome__intro' }, `Bem-vindo ao ${APP.name}.`),
        form,
        h('p', { class: 'welcome__note' }, 'O teu nome fica guardado apenas neste dispositivo.')
      )
    )
  );

  input.focus();
}
