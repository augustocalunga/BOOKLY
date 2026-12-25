import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

import { STORAGE } from '../src/app/config.js';
import {
  STORES,
  closeDatabase,
  openDatabase,
  requestToPromise,
  runTransaction,
  transactionDone
} from '../src/services/db.js';

function createDbName(prefix) {
  return `${prefix}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

async function deleteDb(name) {
  await closeDatabase();
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(name);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
    req.onblocked = () => resolve();
  });
}

async function openRaw(name, version, onUpgrade) {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version);
    req.onupgradeneeded = (event) => {
      onUpgrade(req.result, event.oldVersion, req.transaction, event);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('blocked'));
  });
}

test('configuração DB v2', () => {
  assert.equal(STORAGE.dbName, 'bookly');
  assert.equal(STORAGE.dbVersion, 2);
  assert.deepEqual(STORES, {
    books: 'books',
    files: 'files',
    covers: 'covers',
    bookmarks: 'bookmarks',
    progress: 'progress'
  });
});

test('criação de base nova 0->2 com stores e índices esperados', async (t) => {
  const name = createDbName('bookly-v2-new');
  t.after(async () => deleteDb(name));

  const db = await openDatabase({ name, version: 2 });
  assert.equal(db.version, 2);
  assert.deepEqual([...db.objectStoreNames].sort(), ['bookmarks', 'books', 'covers', 'files', 'progress']);

  const tx = db.transaction(['books', 'files', 'covers', 'bookmarks', 'progress'], 'readonly');
  const books = tx.objectStore('books');
  const files = tx.objectStore('files');
  const covers = tx.objectStore('covers');
  const bookmarks = tx.objectStore('bookmarks');
  const progress = tx.objectStore('progress');

  assert.equal(books.keyPath, 'id');
  assert.equal(files.keyPath, 'bookId');
  assert.equal(covers.keyPath, 'bookId');
  assert.equal(bookmarks.keyPath, 'id');
  assert.equal(progress.keyPath, 'id');

  assert.deepEqual([...books.indexNames].sort(), ['byAddedAt', 'byAuthorNormalized', 'byFileHash', 'byTitle', 'byTitleNormalized']);
  assert.deepEqual([...bookmarks.indexNames].sort(), ['byBook']);
  assert.deepEqual([...progress.indexNames].sort(), ['byBook']);
  assert.equal(books.index('byFileHash').unique, false);

  await transactionDone(tx);
});

test('migração 1->2 preserva dados v1 e adiciona stores/índices em falta', async (t) => {
  const name = createDbName('bookly-v1-migrate');
  t.after(async () => deleteDb(name));

  const v1 = await openRaw(name, 1, (db) => {
    const books = db.createObjectStore('books', { keyPath: 'id' });
    books.createIndex('byTitle', 'title');
    books.createIndex('byAddedAt', 'addedAt');
    db.createObjectStore('files', { keyPath: 'bookId' });
    const bookmarks = db.createObjectStore('bookmarks', { keyPath: 'id' });
    bookmarks.createIndex('byBook', 'bookId');
    db.createObjectStore('progress', { keyPath: 'id' });
  });

  const seedTx = v1.transaction(['books', 'files', 'bookmarks', 'progress'], 'readwrite');
  seedTx.objectStore('books').put({ id: 'b1', title: 'Duna', author: 'Frank Herbert', format: 'epub', addedAt: '2026-01-01T00:00:00.000Z' });
  seedTx.objectStore('files').put({ bookId: 'b1', blob: new Blob(['pdf-bytes']), mimeType: 'application/epub+zip', size: 9 });
  seedTx.objectStore('bookmarks').put({ id: 'bm1', bookId: 'b1', position: 12 });
  seedTx.objectStore('progress').put({ id: 'b1:reading', bookId: 'b1', kind: 'reading', position: 0.25 });
  await transactionDone(seedTx);
  v1.close();

  const db = await openDatabase({ name, version: 2 });
  assert.equal(db.version, 2);
  assert.deepEqual([...db.objectStoreNames].sort(), ['bookmarks', 'books', 'covers', 'files', 'progress']);

  const tx = db.transaction(['books', 'files', 'covers', 'bookmarks', 'progress'], 'readonly');
  const booksStore = tx.objectStore('books');
  const filesStore = tx.objectStore('files');
  const coversStore = tx.objectStore('covers');
  const bookmarksStore = tx.objectStore('bookmarks');
  const progressStore = tx.objectStore('progress');

  assert.deepEqual(await requestToPromise(booksStore.get('b1')), {
    id: 'b1',
    title: 'Duna',
    author: 'Frank Herbert',
    format: 'epub',
    addedAt: '2026-01-01T00:00:00.000Z'
  });
  const file = await requestToPromise(filesStore.get('b1'));
  assert.equal(file.bookId, 'b1');
  assert.equal(file.size, 9);
  assert.equal(file.mimeType, 'application/epub+zip');
  assert.deepEqual(await requestToPromise(bookmarksStore.get('bm1')), { id: 'bm1', bookId: 'b1', position: 12 });
  assert.deepEqual(await requestToPromise(progressStore.get('b1:reading')), { id: 'b1:reading', bookId: 'b1', kind: 'reading', position: 0.25 });
  assert.equal(await requestToPromise(coversStore.get('b1')), undefined);

  assert.deepEqual([...booksStore.indexNames].sort(), ['byAddedAt', 'byAuthorNormalized', 'byFileHash', 'byTitle', 'byTitleNormalized']);
  assert.deepEqual([...progressStore.indexNames].sort(), ['byBook']);
  assert.equal(booksStore.index('byFileHash').unique, false);

  await transactionDone(tx);
});

test('abertura normal de base v2 não duplica índices', async (t) => {
  const name = createDbName('bookly-v2-reopen');
  t.after(async () => deleteDb(name));

  const db1 = await openDatabase({ name, version: 2 });
  const tx1 = db1.transaction(['books'], 'readonly');
  const names1 = [...tx1.objectStore('books').indexNames].sort();
  await transactionDone(tx1);
  await closeDatabase();

  const db2 = await openDatabase({ name, version: 2 });
  const tx2 = db2.transaction(['books', 'progress'], 'readonly');
  const names2 = [...tx2.objectStore('books').indexNames].sort();
  const progressNames = [...tx2.objectStore('progress').indexNames].sort();
  await transactionDone(tx2);

  assert.equal(db2.version, 2);
  assert.deepEqual(names2, names1);
  assert.deepEqual(names2, ['byAddedAt', 'byAuthorNormalized', 'byFileHash', 'byTitle', 'byTitleNormalized']);
  assert.deepEqual(progressNames, ['byBook']);
});

test('runTransaction readwrite conclui e persiste dados', async (t) => {
  const name = createDbName('bookly-tx-ok');
  t.after(async () => deleteDb(name));

  const result = await runTransaction(['books', 'files'], 'readwrite', ({ store }) => {
    store('books').put({ id: 'b2', title: 'Neuromancer', titleNormalized: 'neuromancer', author: 'William Gibson', authorNormalized: 'william gibson', format: 'txt', fileHash: 'h2', addedAt: '2026-01-02T00:00:00.000Z', updatedAt: '2026-01-02T00:00:00.000Z' });
    store('files').put({ bookId: 'b2', blob: new Blob(['hello']), mimeType: 'text/plain', size: 5 });
    return 'ok';
  }, { name, version: 2 });

  assert.equal(result, 'ok');

  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction(['books', 'files'], 'readonly');
  assert.equal((await requestToPromise(tx.objectStore('books').get('b2'))).title, 'Neuromancer');
  assert.equal((await requestToPromise(tx.objectStore('files').get('b2'))).size, 5);
  await transactionDone(tx);
});

test('runTransaction aborta explicitamente e não persiste escrita', async (t) => {
  const name = createDbName('bookly-tx-abort');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  await assert.rejects(
    () => runTransaction(['books'], 'readwrite', ({ store, tx }) => {
      store('books').put({ id: 'b3', title: 'Abortado' });
      tx.abort();
    }, { name, version: 2 })
  );

  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction(['books'], 'readonly');
  assert.equal(await requestToPromise(tx.objectStore('books').get('b3')), undefined);
  await transactionDone(tx);
});

test('runTransaction aborta em erro síncrono do callback e não persiste escrita', async (t) => {
  const name = createDbName('bookly-tx-throw');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  await assert.rejects(
    () => runTransaction(['books'], 'readwrite', ({ store }) => {
      store('books').put({ id: 'b4', title: 'Erro' });
      throw new Error('falha síncrona');
    }, { name, version: 2 }),
    /falha síncrona/
  );

  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction(['books'], 'readonly');
  assert.equal(await requestToPromise(tx.objectStore('books').get('b4')), undefined);
  await transactionDone(tx);
});

test('runTransaction rejeita callback assíncrono (sem await dentro da transacção)', async (t) => {
  const name = createDbName('bookly-tx-async');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  await assert.rejects(
    () => runTransaction(['books'], 'readwrite', async ({ store }) => {
      store('books').put({ id: 'b5', title: 'Async' });
    }, { name, version: 2 }),
    /síncrono/
  );
});

test('runTransaction só resolve após oncomplete (não no sucesso do request)', async (t) => {
  const name = createDbName('bookly-tx-complete');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });

  const originalTransaction = IDBDatabase.prototype.transaction;
  let completeCount = 0;
  let resolveCountAtPromise = null;

  IDBDatabase.prototype.transaction = function patchedTransaction(...args) {
    const tx = originalTransaction.apply(this, args);
    tx.addEventListener('complete', () => {
      completeCount += 1;
    });
    return tx;
  };

  t.after(() => {
    IDBDatabase.prototype.transaction = originalTransaction;
  });

  await runTransaction(['books'], 'readwrite', ({ store }) => {
    store('books').add({ id: 'b6', title: 'Completa' });
  }, { name, version: 2 }).then(() => {
    resolveCountAtPromise = completeCount;
  });

  assert.equal(resolveCountAtPromise, 1);

  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction(['books'], 'readonly');
  assert.equal((await requestToPromise(tx.objectStore('books').get('b6'))).title, 'Completa');
  await transactionDone(tx);
});
