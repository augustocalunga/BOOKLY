import pkg from '../../package.json' with { type: 'json' };

const { version } = pkg;

// name: identidade externa (título do documento, launcher).
// brand: identidade dentro da aplicação (wordmark e textos), sempre em minúsculas.
export const APP = Object.freeze({
  name: 'Bookly',
  brand: 'bookly',
  slogan: 'A tua biblioteca. Ao teu ritmo.',
  version
});

export const STORAGE = Object.freeze({
  preferencesKey: 'bookly:preferences',
  userKey: 'bookly:user',
  dbName: 'bookly',
  dbVersion: 2
});

export const THEMES = Object.freeze(['classic', 'play', 'night']);
export const LANGUAGES = Object.freeze(['pt', 'en']);

export const DEFAULT_PREFERENCES = Object.freeze({
  theme: 'classic',
  language: 'pt'
});
