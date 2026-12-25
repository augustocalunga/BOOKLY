import { STORAGE } from '../app/config.js';

// IndexedDB: armazenamento local de livros e dados associados.
// Esquema v2 (migração incremental a partir da v1):
//   books      metadados do livro (id, title, author, format, addedAt, ...)
//   files      ficheiro original em Blob (bookId)
//   covers     capa do livro em Blob (bookId)
//   bookmarks  marcadores e posições guardadas (id, bookId)
//   progress   progresso de leitura e de áudio, separados (id = "bookId:kind")
export const STORES = Object.freeze({
  books: 'books',
  files: 'files',
  covers: 'covers',
  bookmarks: 'bookmarks',
  progress: 'progress'
});

let connection = null;
let connectionName = null;
let connectionVersion = null;

export function isIndexedDBSupported() {
  return typeof indexedDB !== 'undefined' && indexedDB !== null;
}

function ensureIndex(store, name, keyPath, options) {
  if (!store.indexNames.contains(name)) {
    store.createIndex(name, keyPath, options);
  }
}

// Migração incremental. oldVersion 0 = base nova; 1 = base da Tarefa 01.
// Usa a transacção de versionchange (request.transaction) para aceder a stores existentes.
function upgradeDatabase(db, oldVersion, tx) {
  if (oldVersion < 1) {
    const books = db.createObjectStore(STORES.books, { keyPath: 'id' });
    ensureIndex(books, 'byTitle', 'title');
    ensureIndex(books, 'byAddedAt', 'addedAt');

    db.createObjectStore(STORES.files, { keyPath: 'bookId' });

    const bookmarks = db.createObjectStore(STORES.bookmarks, { keyPath: 'id' });
    ensureIndex(bookmarks, 'byBook', 'bookId');

    db.createObjectStore(STORES.progress, { keyPath: 'id' });
  }

  if (oldVersion < 2) {
    const books = db.objectStoreNames.contains(STORES.books)
      ? tx.objectStore(STORES.books)
      : db.createObjectStore(STORES.books, { keyPath: 'id' });
    ensureIndex(books, 'byTitle', 'title');
    ensureIndex(books, 'byAddedAt', 'addedAt');
    ensureIndex(books, 'byTitleNormalized', 'titleNormalized');
    ensureIndex(books, 'byAuthorNormalized', 'authorNormalized');
    ensureIndex(books, 'byFileHash', 'fileHash', { unique: false });

    if (!db.objectStoreNames.contains(STORES.files)) {
      db.createObjectStore(STORES.files, { keyPath: 'bookId' });
    }

    if (!db.objectStoreNames.contains(STORES.covers)) {
      db.createObjectStore(STORES.covers, { keyPath: 'bookId' });
    }

    const bookmarks = db.objectStoreNames.contains(STORES.bookmarks)
      ? tx.objectStore(STORES.bookmarks)
      : db.createObjectStore(STORES.bookmarks, { keyPath: 'id' });
    ensureIndex(bookmarks, 'byBook', 'bookId');

    const progress = db.objectStoreNames.contains(STORES.progress)
      ? tx.objectStore(STORES.progress)
      : db.createObjectStore(STORES.progress, { keyPath: 'id' });
    ensureIndex(progress, 'byBook', 'bookId');
  }
}

// Abre (e cria/migra, se necessário) a base de dados. A ligação é reutilizada.
export function openDatabase(options = {}) {
  const name = options.name ?? STORAGE.dbName;
  const version = options.version ?? STORAGE.dbVersion;

  if (!isIndexedDBSupported()) {
    return Promise.reject(new Error('IndexedDB não é suportado neste navegador.'));
  }
  if (connection && connectionName === name && connectionVersion === version) return connection;

  if (connection) {
    // Nome/versão diferentes: fecha a ligação anterior antes de abrir outra.
    const previous = connection;
    connection = null;
    connectionName = null;
    connectionVersion = null;
    Promise.resolve(previous).then((db) => db.close()).catch(() => {});
  }

  connectionName = name;
  connectionVersion = version;

  connection = new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);

    request.onupgradeneeded = (event) => {
      upgradeDatabase(request.result, event.oldVersion, request.transaction);
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        if (connectionName === name && connectionVersion === version) {
          connection = null;
          connectionName = null;
          connectionVersion = null;
        }
      };
      resolve(db);
    };

    request.onerror = () => {
      if (connectionName === name && connectionVersion === version) {
        connection = null;
        connectionName = null;
        connectionVersion = null;
      }
      reject(request.error);
    };

    request.onblocked = () => {
      if (connectionName === name && connectionVersion === version) {
        connection = null;
        connectionName = null;
        connectionVersion = null;
      }
      reject(new Error('A base de dados está bloqueada por outro separador.'));
    };
  });

  return connection;
}

export function closeDatabase() {
  const current = connection;
  connection = null;
  connectionName = null;
  connectionVersion = null;
  if (!current) return Promise.resolve();
  return Promise.resolve(current)
    .then((db) => {
      db.close();
    })
    .catch(() => {});
}

export function requestToPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function transactionDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || new DOMException('Transacção abortada.', 'AbortError'));
    tx.onerror = () => {
      const err = tx.error;
      if (err && err.name === 'AbortError') {
        reject(err);
        return;
      }
      reject(err || new Error('Erro na transacção IndexedDB.'));
    };
  });
}

// Executa trabalho síncrono numa transacção. A promessa resolve apenas em oncomplete.
export async function runTransaction(storeNames, mode, work, options = {}) {
  const db = await openDatabase(options);
  const names = Array.isArray(storeNames) ? storeNames : [storeNames];
  const tx = db.transaction(names, mode);
  const done = transactionDone(tx);

  let result;
  try {
    result = work({
      tx,
      store(name) {
        return tx.objectStore(name);
      }
    });
  } catch (error) {
    try {
      tx.abort();
    } catch {
      // A transacção pode já ter terminado (ex.: erro de request).
    }
    await done.catch(() => {});
    throw error;
  }

  if (result && typeof result.then === 'function') {
    try {
      tx.abort();
    } catch {
      // ignora
    }
    await done.catch(() => {});
    throw new TypeError('runTransaction: o callback work deve ser síncrono.');
  }

  await done;
  return result;
}
