import { DEFAULT_PREFERENCES, LANGUAGES, STORAGE, THEMES } from '../../app/config.js';
import { readJSON, writeJSON } from '../../services/storage.js';

// Preferências guardadas em LocalStorage. Valores inválidos voltam ao predefinido.
export function loadPreferences() {
  const stored = readJSON(STORAGE.preferencesKey, null);
  const source = stored && typeof stored === 'object' ? stored : {};

  return {
    ...DEFAULT_PREFERENCES,
    theme: THEMES.includes(source.theme) ? source.theme : DEFAULT_PREFERENCES.theme,
    language: LANGUAGES.includes(source.language) ? source.language : DEFAULT_PREFERENCES.language
  };
}

export function savePreferences(preferences) {
  return writeJSON(STORAGE.preferencesKey, preferences);
}

export function applyPreferences(preferences) {
  const root = document.documentElement;
  root.dataset.theme = preferences.theme;
  root.lang = preferences.language;
}

export function initPersonalization() {
  const preferences = loadPreferences();
  applyPreferences(preferences);
  return preferences;
}
