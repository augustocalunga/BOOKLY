import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

import { STORAGE } from '../src/app/config.js';
import { STORES, closeDatabase, openDatabase, requestToPromise, transactionDone } from '../src/services/db.js';
import { normalizeTitle, normalizeAuthor } from '../src/modules/library/normalize.js';
import { sha256HexFromBlob } from '../src/modules/library/hash.js';
import {
  addBook,
  deleteBook,
  findBookByHash,
  getBookById,
  getBookCover,
  getBookFile,
  listBooks,
  searchBooks,
  LibraryError,
  LIBRARY_ERROR_CODES
} from '../src/modules/library/repository.js';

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

function makeFile(name, content, type = 'text/plain') {
  return new File([content], name, { type });
}

function makePdfFile(name = 'livro.pdf', content = '%PDF-1.4 fake') {
  return new File([content], name, { type: 'application/pdf' });
}

async function countStore(name, storeName) {
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([storeName], 'readonly');
  const count = await requestToPromise(tx.objectStore(storeName).count());
  await transactionDone(tx);
  return count;
}

async function getStoreRecord(name, storeName, key) {
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([storeName], 'readonly');
  const value = await requestToPromise(tx.objectStore(storeName).get(key));
  await transactionDone(tx);
  return value;
}

async function getAllStoreRecords(name, storeName) {
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([storeName], 'readonly');
  const value = await requestToPromise(tx.objectStore(storeName).getAll());
  await transactionDone(tx);
  return value;
}

async function seedAssociatedRecords(name, bookId) {
  await openDatabase({ name, version: 2 });
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([STORES.bookmarks, STORES.progress], 'readwrite');
  tx.objectStore(STORES.bookmarks).put({ id: `${bookId}:bm1`, bookId, position: 10 });
  tx.objectStore(STORES.bookmarks).put({ id: `${bookId}:bm2`, bookId, position: 20 });
  tx.objectStore(STORES.progress).put({ id: `${bookId}:reading`, bookId, kind: 'reading', percent: 0.5 });
  tx.objectStore(STORES.progress).put({ id: `${bookId}:audio`, bookId, kind: 'audio', seconds: 123 });
  await transactionDone(tx);
}

test('addBook: adiciona livro com ficheiro e normaliza metadados', async (t) => {
  const name = createDbName('repo-add');
  t.after(async () => deleteDb(name));

  const file = makePdfFile('meu-livro.pdf', 'conteudo pdf unico');
  const result = await addBook({
    title: '  O Coração   das Trevas ',
    author: '  JOSÉ   SARAMAGO ',
    format: 'pdf',
    file
  }, { name, version: 2 });

  assert.equal(result.status, 'added');
  assert.equal(result.duplicate, false);
  assert.ok(result.book.id);
  assert.equal(result.book.title, 'O Coração   das Trevas');
  assert.equal(result.book.titleNormalized, normalizeTitle('  O Coração   das Trevas '));
  assert.equal(result.book.author, 'JOSÉ   SARAMAGO');
  assert.equal(result.book.authorNormalized, normalizeAuthor('  JOSÉ   SARAMAGO '));
  assert.equal(result.book.format, 'pdf');
  assert.equal(result.book.mimeType, 'application/pdf');
  assert.equal(result.book.size, file.size);
  assert.match(result.book.fileHash, /^[a-f0-9]{64}$/);
  assert.equal(typeof result.book.addedAt, 'number');
  assert.equal(typeof result.book.updatedAt, 'number');
  assert.equal(result.book.addedAt, result.book.updatedAt);

  const storedBook = await getStoreRecord(name, STORES.books, result.book.id);
  const storedFile = await getStoreRecord(name, STORES.files, result.book.id);
  const storedCover = await getStoreRecord(name, STORES.covers, result.book.id);

  assert.deepEqual(storedBook, result.book);
  assert.equal(storedFile.bookId, result.book.id);
  assert.equal(storedFile.size, file.size);
  assert.equal(storedFile.mimeType, 'application/pdf');
  assert.ok(storedFile.blob instanceof Blob);
  assert.equal(await storedFile.blob.text(), 'conteudo pdf unico');
  assert.equal(storedCover, undefined);
});

test('addBook: adiciona livro com capa', async (t) => {
  const name = createDbName('repo-cover');
  t.after(async () => deleteDb(name));

  const file = makeFile('livro.txt', 'texto com capa', 'text/plain');
  const cover = new Blob(['fake-image'], { type: 'image/png' });

  const result = await addBook({
    title: 'Livro com capa',
    author: 'Autora',
    format: 'txt',
    file,
    cover
  }, { name, version: 2 });

  assert.equal(result.status, 'added');
  const storedCover = await getStoreRecord(name, STORES.covers, result.book.id);
  assert.equal(storedCover.bookId, result.book.id);
  assert.equal(storedCover.mimeType, 'image/png');
  assert.equal(await storedCover.blob.text(), 'fake-image');
});

test('addBook: adiciona sem capa (não cria registo em covers)', async (t) => {
  const name = createDbName('repo-nocover');
  t.after(async () => deleteDb(name));

  const result = await addBook({
    title: 'Sem capa',
    author: '',
    format: 'epub',
    file: new File(['epub-bytes'], 'a.epub', { type: 'application/epub+zip' })
  }, { name, version: 2 });

  assert.equal(result.status, 'added');
  assert.equal(result.book.author, '');
  assert.equal(result.book.authorNormalized, '');
  assert.equal(await getStoreRecord(name, STORES.covers, result.book.id), undefined);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('addBook: duplicado por conteúdo (nomes diferentes) não cria novos registos', async (t) => {
  const name = createDbName('repo-dup');
  t.after(async () => deleteDb(name));

  const content = 'MESMO CONTEUDO';
  const first = await addBook({
    title: 'Primeiro',
    author: 'Autor',
    format: 'txt',
    file: makeFile('original.txt', content)
  }, { name, version: 2 });

  const second = await addBook({
    title: 'Outro título',
    author: 'Outro autor',
    format: 'txt',
    file: makeFile('nome-diferente.txt', content)
  }, { name, version: 2 });

  assert.equal(second.status, 'duplicate');
  assert.equal(second.duplicate, true);
  assert.equal(second.book.id, first.book.id);
  assert.equal(second.existingBook.id, first.book.id);

  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.files), 1);
  assert.equal(await countStore(name, STORES.covers), 0);

  const stored = await getBookById(first.book.id, { name, version: 2 });
  assert.deepEqual(stored, first.book);
});

test('addBook: conteúdos diferentes criam livros diferentes', async (t) => {
  const name = createDbName('repo-diff');
  t.after(async () => deleteDb(name));

  const a = await addBook({ title: 'A', author: 'A', format: 'txt', file: makeFile('a.txt', 'AAA') }, { name, version: 2 });
  const b = await addBook({ title: 'B', author: 'B', format: 'txt', file: makeFile('b.txt', 'BBB') }, { name, version: 2 });

  assert.equal(a.status, 'added');
  assert.equal(b.status, 'added');
  assert.notEqual(a.book.id, b.book.id);
  assert.notEqual(a.book.fileHash, b.book.fileHash);
  assert.equal(await countStore(name, STORES.books), 2);
  assert.equal(await countStore(name, STORES.files), 2);
});

test('addBook: verificação de duplicados dentro da transacção de escrita (concorrência)', async (t) => {
  const name = createDbName('repo-race');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });

  const content = 'mesmo-conteudo-concorrente';
  const fileA = makeFile('a.txt', content);
  const fileB = makeFile('b.txt', content);

  // Dispara em paralelo: ambos passam pelo hash + verificação pré-tx antes de um concluir.
  const [r1, r2] = await Promise.all([
    addBook({ title: 'Livro A', author: 'Autor', format: 'txt', file: fileA }, { name, version: 2 }),
    addBook({ title: 'Livro B', author: 'Autor', format: 'txt', file: fileB }, { name, version: 2 })
  ]);

  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, ['added', 'duplicate']);
  const added = r1.status === 'added' ? r1 : r2;
  const dup = r1.status === 'duplicate' ? r1 : r2;
  assert.equal(dup.existingBook.id, added.book.id);

  // Apenas um registo persistido (verificação dentro da tx de escrita impediu o segundo).
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.files), 1);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('getBookById: devolve metadados e null quando não existe', async (t) => {
  const name = createDbName('repo-get');
  t.after(async () => deleteDb(name));

  const added = await addBook({ title: 'Duna', author: 'Frank Herbert', format: 'epub', file: makeFile('d.epub', 'duna', 'application/epub+zip') }, { name, version: 2 });

  const found = await getBookById(added.book.id, { name, version: 2 });
  assert.deepEqual(found, added.book);
  assert.equal(await getBookById('nao-existe', { name, version: 2 }), null);
  assert.equal(await getBookById('', { name, version: 2 }), null);
});

test('getBookFile e getBookCover: devolvem blob original e null quando ausente', async (t) => {
  const name = createDbName('repo-file-cover');
  t.after(async () => deleteDb(name));

  const content = 'conteudo original do ficheiro';
  const added = await addBook({
    title: 'Com ficheiro',
    author: 'A',
    format: 'txt',
    file: makeFile('f.txt', content, 'text/plain')
  }, { name, version: 2 });

  const file = await getBookFile(added.book.id, { name, version: 2 });
  assert.equal(file.bookId, added.book.id);
  assert.equal(file.mimeType, 'text/plain');
  assert.equal(file.size, content.length);
  assert.ok(file.blob instanceof Blob);
  assert.equal(await file.blob.text(), content);

  assert.equal(await getBookCover(added.book.id, { name, version: 2 }), null);
  assert.equal(await getBookFile('nao-existe', { name, version: 2 }), null);
  assert.equal(await getBookCover('nao-existe', { name, version: 2 }), null);
});

test('findBookByHash: encontra por hash e devolve null quando não existe', async (t) => {
  const name = createDbName('repo-hash');
  t.after(async () => deleteDb(name));

  const file = makeFile('hash.txt', 'hash-me');
  const hash = await sha256HexFromBlob(file);
  const added = await addBook({ title: 'Hash', author: 'A', format: 'txt', file }, { name, version: 2 });

  const found = await findBookByHash(hash, { name, version: 2 });
  assert.deepEqual(found, added.book);
  assert.equal(await findBookByHash('0'.repeat(64), { name, version: 2 }), null);
  await assert.rejects(() => findBookByHash('', { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_DATA);
});

test('listBooks: vazio, ordenação por título/data e direcções; sem blobs', async (t) => {
  const name = createDbName('repo-list');
  t.after(async () => deleteDb(name));

  assert.deepEqual(await listBooks({}, { name, version: 2 }), []);

  const b1 = await addBook({ title: 'Zulu', author: 'A', format: 'txt', file: makeFile('z.txt', 'z') }, { name, version: 2 });
  // garantir addedAt diferentes
  await new Promise((r) => setTimeout(r, 5));
  const b2 = await addBook({ title: 'Árvore', author: 'B', format: 'txt', file: makeFile('a.txt', 'a') }, { name, version: 2 });
  await new Promise((r) => setTimeout(r, 5));
  const b3 = await addBook({ title: 'Memórias', author: 'C', format: 'txt', file: makeFile('m.txt', 'm') }, { name, version: 2 });

  const byTitleAsc = await listBooks({ sortBy: 'title', order: 'asc' }, { name, version: 2 });
  assert.deepEqual(byTitleAsc.map((b) => b.id), [b2.book.id, b3.book.id, b1.book.id]); // Árvore, Memórias, Zulu

  const byTitleDesc = await listBooks({ sortBy: 'title', order: 'desc' }, { name, version: 2 });
  assert.deepEqual(byTitleDesc.map((b) => b.id), [b1.book.id, b3.book.id, b2.book.id]);

  const byAddedAsc = await listBooks({ sortBy: 'addedAt', order: 'asc' }, { name, version: 2 });
  assert.deepEqual(byAddedAsc.map((b) => b.id), [b1.book.id, b2.book.id, b3.book.id]);

  const byAddedDesc = await listBooks({ sortBy: 'addedAt', order: 'desc' }, { name, version: 2 });
  assert.deepEqual(byAddedDesc.map((b) => b.id), [b3.book.id, b2.book.id, b1.book.id]);

  // parâmetro inválido => comportamento previsível (default title asc)
  const fallback = await listBooks({ sortBy: 'nope', order: 'sideways' }, { name, version: 2 });
  assert.deepEqual(fallback.map((b) => b.id), byTitleAsc.map((b) => b.id));

  // sem blobs
  for (const item of byTitleAsc) {
    assert.equal('blob' in item, false);
    assert.equal(Object.prototype.hasOwnProperty.call(item, 'file'), false);
  }
});

test('searchBooks: pesquisa parcial por título/autor ignorando acentos, maiúsculas e espaços', async (t) => {
  const name = createDbName('repo-search');
  t.after(async () => deleteDb(name));

  await addBook({ title: 'O Coração das Trevas', author: 'Joseph Conrad', format: 'txt', file: makeFile('c1.txt', 'c1') }, { name, version: 2 });
  await addBook({ title: 'Memórias Póstumas de Brás Cubas', author: 'Machado de Assis', format: 'txt', file: makeFile('c2.txt', 'c2') }, { name, version: 2 });
  await addBook({ title: 'Dom Casmurro', author: 'MACHADO DE ASSIS', format: 'txt', file: makeFile('c3.txt', 'c3') }, { name, version: 2 });

  const byTitle = await searchBooks('  CORACAO  ', {}, { name, version: 2 });
  assert.equal(byTitle.length, 1);
  assert.equal(byTitle[0].title, 'O Coração das Trevas');

  const byAuthor = await searchBooks('machado   de   assis', {}, { name, version: 2 });
  assert.equal(byAuthor.length, 2);
  assert.deepEqual(byAuthor.map((b) => b.title).sort(), ['Dom Casmurro', 'Memórias Póstumas de Brás Cubas']);

  const partial = await searchBooks('bras', {}, { name, version: 2 });
  assert.equal(partial.length, 1);
  assert.equal(partial[0].author, 'Machado de Assis');

  const empty = await searchBooks('inexistente', {}, { name, version: 2 });
  assert.deepEqual(empty, []);

  // query vazia devolve todos (comportamento previsível)
  const all = await searchBooks('   ', { sortBy: 'title', order: 'asc' }, { name, version: 2 });
  assert.equal(all.length, 3);
});

test('deleteBook: remove livro, ficheiro, capa, bookmarks e progress associados (atómico) e preserva outros', async (t) => {
  const name = createDbName('repo-delete');
  t.after(async () => deleteDb(name));

  const a = await addBook({ title: 'A', author: 'A', format: 'txt', file: makeFile('a-del.txt', 'A'), cover: new Blob(['ca'], { type: 'image/png' }) }, { name, version: 2 });
  const b = await addBook({ title: 'B', author: 'B', format: 'txt', file: makeFile('b-del.txt', 'B'), cover: new Blob(['cb'], { type: 'image/png' }) }, { name, version: 2 });
  await seedAssociatedRecords(name, a.book.id);
  await seedAssociatedRecords(name, b.book.id);

  const result = await deleteBook(a.book.id, { name, version: 2 });
  assert.deepEqual(result, { status: 'deleted', deleted: true, bookId: a.book.id });

  assert.equal(await getBookById(a.book.id, { name, version: 2 }), null);
  assert.equal(await getBookFile(a.book.id, { name, version: 2 }), null);
  assert.equal(await getBookCover(a.book.id, { name, version: 2 }), null);

  const bookmarks = await getAllStoreRecords(name, STORES.bookmarks);
  const progress = await getAllStoreRecords(name, STORES.progress);
  assert.deepEqual(bookmarks.map((r) => r.bookId), [b.book.id, b.book.id]);
  assert.deepEqual(progress.map((r) => r.bookId).sort(), [b.book.id, b.book.id]);

  // outro livro intacto
  assert.deepEqual(await getBookById(b.book.id, { name, version: 2 }), b.book);
  assert.equal((await getBookFile(b.book.id, { name, version: 2 })).blob instanceof Blob, true);
  assert.equal((await getBookCover(b.book.id, { name, version: 2 })).blob instanceof Blob, true);
});

test('deleteBook: livro inexistente devolve resultado claro sem erro', async (t) => {
  const name = createDbName('repo-delete-missing');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  const result = await deleteBook('missing-id', { name, version: 2 });
  assert.deepEqual(result, { status: 'not_found', deleted: false, bookId: 'missing-id' });
});

test('deleteBook: atomicidade perante falha na transacção (não deixa remoção parcial)', async (t) => {
  const name = createDbName('repo-delete-atomic');
  t.after(async () => deleteDb(name));

  const added = await addBook({ title: 'Atomic', author: 'A', format: 'txt', file: makeFile('atomic.txt', 'atomic'), cover: new Blob(['c']) }, { name, version: 2 });
  await seedAssociatedRecords(name, added.book.id);

  const originalDelete = IDBObjectStore.prototype.delete;
  IDBObjectStore.prototype.delete = function patchedDelete(key) {
    // falha ao apagar a capa -> deve abortar toda a transacção
    if (this.name === STORES.covers && key === added.book.id) {
      throw new Error('falha simulada ao apagar capa');
    }
    return originalDelete.call(this, key);
  };
  t.after(() => {
    IDBObjectStore.prototype.delete = originalDelete;
  });

  await assert.rejects(() => deleteBook(added.book.id, { name, version: 2 }));

  // estado deve permanecer consistente (nada removido)
  assert.deepEqual(await getBookById(added.book.id, { name, version: 2 }), added.book);
  assert.ok(await getBookFile(added.book.id, { name, version: 2 }));
  assert.ok(await getBookCover(added.book.id, { name, version: 2 }));
  const bookmarks = await getAllStoreRecords(name, STORES.bookmarks);
  const progress = await getAllStoreRecords(name, STORES.progress);
  assert.equal(bookmarks.filter((r) => r.bookId === added.book.id).length, 2);
  assert.equal(progress.filter((r) => r.bookId === added.book.id).length, 2);
});

test('addBook: falha de IndexedDB não deixa registos parciais', async (t) => {
  const name = createDbName('repo-add-atomic');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });

  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function patchedPut(value) {
    if (this.name === STORES.files) {
      throw new Error('falha simulada ao gravar ficheiro');
    }
    return originalPut.call(this, value);
  };
  t.after(() => {
    IDBObjectStore.prototype.put = originalPut;
  });

  await assert.rejects(
    () => addBook({ title: 'Falha', author: 'A', format: 'txt', file: makeFile('falha.txt', 'falha') }, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.DB_ERROR
  );

  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('addBook: QuotaExceededError é reportada e não deixa registos parciais', async (t) => {
  const name = createDbName('repo-quota');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });

  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function patchedPut(value) {
    if (this.name === STORES.files) {
      const err = new DOMException('Quota exceeded', 'QuotaExceededError');
      throw err;
    }
    return originalPut.call(this, value);
  };
  t.after(() => {
    IDBObjectStore.prototype.put = originalPut;
  });

  await assert.rejects(
    () => addBook({ title: 'Quota', author: 'A', format: 'txt', file: makeFile('q.txt', 'quota') }, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.QUOTA_EXCEEDED
  );

  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('addBook: erro de cálculo de hash é reportado e nada é gravado', async (t) => {
  const name = createDbName('repo-hash-fail');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  const badFile = {
    name: 'bad.bin',
    type: 'application/octet-stream',
    size: 10,
    slice() {
      return {
        arrayBuffer() {
          return Promise.reject(new Error('leitura falhou'));
        }
      };
    }
  };

  await assert.rejects(
    () => addBook({ title: 'Bad', author: 'A', format: 'txt', file: badFile }, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.HASH_FAILED
  );

  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
});

test('addBook: dados inválidos / ficheiro inválido / capa inválida', async (t) => {
  const name = createDbName('repo-invalid');
  t.after(async () => deleteDb(name));

  await assert.rejects(() => addBook(null, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_DATA);
  await assert.rejects(() => addBook({ title: ' ', author: 'A', format: 'txt', file: makeFile('a.txt', 'a') }, { name, version: 2 }), (e) => e.code === LIBRARY_ERROR_CODES.INVALID_DATA);
  await assert.rejects(() => addBook({ title: 'T', author: 'A', format: 'doc', file: makeFile('a.txt', 'a') }, { name, version: 2 }), (e) => e.code === LIBRARY_ERROR_CODES.INVALID_DATA);
  await assert.rejects(() => addBook({ title: 'T', author: 'A', format: 'txt', file: {} }, { name, version: 2 }), (e) => e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  await assert.rejects(() => addBook({ title: 'T', author: 'A', format: 'txt', file: makeFile('a.txt', 'a'), cover: {} }, { name, version: 2 }), (e) => e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});
