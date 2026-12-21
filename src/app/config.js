import { version } from '../../package.json';

export const APP = Object.freeze({
  name: 'BOOKLY',
  slogan: 'A tua biblioteca. Ao teu ritmo.',
  version
});

export const STORAGE = Object.freeze({
  preferencesKey: 'bookly:preferences',
  dbName: 'bookly',
  dbVersion: 1
});

export const THEMES = Object.freeze(['classic', 'play', 'night']);
export const LANGUAGES = Object.freeze(['pt', 'en']);

export const DEFAULT_PREFERENCES = Object.freeze({
  theme: 'classic',
  language: 'pt'
});
