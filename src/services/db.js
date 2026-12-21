import { STORAGE } from '../app/config.js';

// IndexedDB: armazenamento local de livros e dados associados.
// Esquema da versão 1 (provisório — ainda não há dados de utilizadores):
//   books      metadados do livro (id, title, author, format, addedAt, ...)
//   files      ficheiro original em Blob (bookId)
//   bookmarks  marcadores e posições guardadas (id, bookId)
//   progress   progresso de leitura e de áudio, separados (id = "bookId:kind")
export const STORES = Object.freeze({
  books: 'books',
  files: 'files',
  bookmarks: 'bookmarks',
  progress: 'progress'
});

let connection = null;

export function isIndexedDBSupported() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function createSchema(db) {
  if (!db.objectStoreNames.contains(STORES.books)) {
    const books = db.createObjectStore(STORES.books, { keyPath: 'id' });
    books.createIndex('byTitle', 'title');
    books.createIndex('byAddedAt', 'addedAt');
  }
  if (!db.objectStoreNames.contains(STORES.files)) {
    db.createObjectStore(STORES.files, { keyPath: 'bookId' });
  }
  if (!db.objectStoreNames.contains(STORES.bookmarks)) {
    const bookmarks = db.createObjectStore(STORES.bookmarks, { keyPath: 'id' });
    bookmarks.createIndex('byBook', 'bookId');
  }
  if (!db.objectStoreNames.contains(STORES.progress)) {
    db.createObjectStore(STORES.progress, { keyPath: 'id' });
  }
}

// Abre (e cria, se necessário) a base de dados. A ligação é reutilizada.
export function openDatabase() {
  if (!isIndexedDBSupported()) {
    return Promise.reject(new Error('IndexedDB não é suportado neste navegador.'));
  }
  if (connection) return connection;

  connection = new Promise((resolve, reject) => {
    const request = indexedDB.open(STORAGE.dbName, STORAGE.dbVersion);

    request.onupgradeneeded = () => createSchema(request.result);

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        connection = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      connection = null;
      reject(request.error);
    };

    request.onblocked = () => {
      connection = null;
      reject(new Error('A base de dados está bloqueada por outro separador.'));
    };
  });

  return connection;
}
