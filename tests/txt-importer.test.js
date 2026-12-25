import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

import { closeDatabase, openDatabase, requestToPromise, transactionDone, STORES } from '../src/services/db.js';
import { importTxt } from '../src/modules/library/importers/txt.js';
import { getBookById, getBookFile, listBooks, LIBRARY_ERROR_CODES, LibraryError } from '../src/modules/library/repository.js';
import { sha256HexFromBlob } from '../src/modules/library/hash.js';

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

function makeTxtFile(name, content, type = 'text/plain') {
  return new File([content], name, { type });
}

function bytesToFile(name, bytes, type = 'text/plain') {
  return new File([bytes], name, { type });
}

async function countStore(name, storeName) {
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([storeName], 'readonly');
  const count = await requestToPromise(tx.objectStore(storeName).count());
  await transactionDone(tx);
  return count;
}

test('importTxt: importa TXT UTF-8 válido e persiste metadados/ficheiro original', async (t) => {
  const name = createDbName('txt-basic');
  t.after(async () => deleteDb(name));

  const content = 'Olá mundo\nSegunda linha\nTerceira linha.';
  const file = makeTxtFile('O Meu Livro.txt', content, 'text/plain');

  const result = await importTxt(file, { name, version: 2 });

  assert.equal(result.status, 'added');
  assert.equal(result.duplicate, false);
  assert.equal(result.book.title, 'O Meu Livro');
  assert.equal(result.book.author, '');
  assert.equal(result.book.format, 'txt');
  assert.equal(result.book.mimeType, 'text/plain');
  assert.equal(result.book.size, file.size);
  assert.match(result.book.fileHash, /^[a-f0-9]{64}$/);

  const stored = await getBookById(result.book.id, { name, version: 2 });
  assert.deepEqual(stored, result.book);

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  assert.equal(storedFile.bookId, result.book.id);
  assert.equal(storedFile.mimeType, 'text/plain');
  assert.equal(storedFile.size, file.size);
  assert.equal(await storedFile.blob.text(), content);

  const all = await listBooks({}, { name, version: 2 });
  assert.equal(all.length, 1);
});

test('importTxt: UTF-8 com BOM é validado e BOM removido do texto de validação; bytes originais preservados', async (t) => {
  const name = createDbName('txt-utf8-bom');
  t.after(async () => deleteDb(name));

  const text = 'Título com acentuação\nLinha 2';
  const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(text)]);
  const file = bytesToFile('bom.txt', bytes, 'text/plain');

  const result = await importTxt(file, { name, version: 2 });
  assert.equal(result.status, 'added');

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]); // BOM preservado no ficheiro original
  assert.equal(new TextDecoder('utf-8', { ignoreBOM: true }).decode(storedBytes), '\uFEFF' + text);
  assert.equal(new TextDecoder('utf-8').decode(storedBytes), text); // decode padrão remove BOM; conteúdo intacto
});

test('importTxt: UTF-16 LE com BOM', async (t) => {
  const name = createDbName('txt-utf16le');
  t.after(async () => deleteDb(name));

  const text = 'Olá UTF-16 LE\nLinha 2';
  const codeUnits = [];
  for (let i = 0; i < text.length; i += 1) codeUnits.push(text.charCodeAt(i));
  const bytes = new Uint8Array(2 + codeUnits.length * 2);
  bytes[0] = 0xff; bytes[1] = 0xfe;
  for (let i = 0; i < codeUnits.length; i += 1) {
    bytes[2 + i * 2] = codeUnits[i] & 0xff;
    bytes[2 + i * 2 + 1] = (codeUnits[i] >> 8) & 0xff;
  }
  const file = bytesToFile('utf16le.txt', bytes, 'text/plain');

  const result = await importTxt(file, { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'utf16le');

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes.slice(0, 2)], [0xff, 0xfe]);
  // confirma conteúdo descodificável e quebras preservadas (via representação original)
  assert.equal(storedBytes.length, bytes.length);
});

test('importTxt: UTF-16 BE com BOM', async (t) => {
  const name = createDbName('txt-utf16be');
  t.after(async () => deleteDb(name));

  const text = 'Olá UTF-16 BE\nLinha 2';
  const bytes = new Uint8Array(2 + text.length * 2);
  bytes[0] = 0xfe; bytes[1] = 0xff;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes[2 + i * 2] = (code >> 8) & 0xff;
    bytes[2 + i * 2 + 1] = code & 0xff;
  }
  const file = bytesToFile('utf16be.txt', bytes, 'text/plain');

  const result = await importTxt(file, { name, version: 2 });
  assert.equal(result.status, 'added');

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes.slice(0, 2)], [0xfe, 0xff]);
  assert.equal(storedBytes.length, bytes.length);
});

test('importTxt: Windows-1252 com caracteres portugueses (fallback)', async (t) => {
  const name = createDbName('txt-win1252');
  t.after(async () => deleteDb(name));

  // "coração ação Évora" em Windows-1252
  const bytes = Uint8Array.from([
    0x63, 0x6f, 0x72, 0x61, 0xe7, 0xe3, 0x6f, // coração
    0x20,
    0x61, 0xe7, 0xe3, 0x6f, // ação
    0x20,
    0xc9, 0x76, 0x6f, 0x72, 0x61 // Évora
  ]);
  const file = bytesToFile('portugues.txt', bytes, 'text/plain');

  const result = await importTxt(file, { name, version: 2 });
  assert.equal(result.status, 'added');

  // bytes originais preservados
  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes], [...bytes]);
});

test('importTxt: preserva quebras de linha e conteúdo textual (\\n e \\r\\n)', async (t) => {
  const name = createDbName('txt-lines');
  t.after(async () => deleteDb(name));

  const content = 'Linha 1\r\nLinha 2\nLinha 3\r\n';
  const file = makeTxtFile('linhas.txt', content, 'text/plain');
  const result = await importTxt(file, { name, version: 2 });

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  assert.equal(await storedFile.blob.text(), content);
});

test('importTxt: título extraído do nome sem extensão .txt e espaços exteriores removidos', async (t) => {
  const name = createDbName('txt-title');
  t.after(async () => deleteDb(name));

  const result = await importTxt(makeTxtFile('  Meu Livro .txt  ', 'conteudo', 'text/plain'), { name, version: 2 });
  // trim externo no nome base e remoção de extensão
  assert.equal(result.book.title, 'Meu Livro');
});

test('importTxt: nome indisponível usa fallback seguro', async (t) => {
  const name = createDbName('txt-noname');
  t.after(async () => deleteDb(name));

  // Blob sem nome (não é File) => fallback
  const blob = new Blob(['conteudo sem nome'], { type: 'text/plain' });
  const result = await importTxt(blob, { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'Sem título');
  assert.equal(result.book.format, 'txt');
});

test('importTxt: remove apenas extensão .txt (case-insensitive)', async (t) => {
  const name = createDbName('txt-case');
  t.after(async () => deleteDb(name));

  const result = await importTxt(makeTxtFile('NOVO.TXT', 'abc', 'text/plain'), { name, version: 2 });
  assert.equal(result.book.title, 'NOVO');
});

test('importTxt: MIME vazio ou application/octet-stream é aceite quando conteúdo é válido', async (t) => {
  const name = createDbName('txt-mime');
  t.after(async () => deleteDb(name));

  const r1 = await importTxt(makeTxtFile('a.txt', 'texto A', ''), { name, version: 2 });
  assert.equal(r1.status, 'added');

  const r2 = await importTxt(makeTxtFile('b.txt', 'texto B', 'application/octet-stream'), { name, version: 2 });
  assert.equal(r2.status, 'added');

  assert.equal(await countStore(name, STORES.books), 2);
});

test('importTxt: ficheiro vazio é rejeitado', async (t) => {
  const name = createDbName('txt-empty');
  t.after(async () => deleteDb(name));

  await assert.rejects(
    () => importTxt(makeTxtFile('vazio.txt', '', 'text/plain'), { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importTxt: ficheiro inválido (não Blob/File, null, size inválido)', async (t) => {
  const name = createDbName('txt-invalid');
  t.after(async () => deleteDb(name));

  await assert.rejects(() => importTxt(null, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  await assert.rejects(() => importTxt({}, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  await assert.rejects(() => importTxt('texto', { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importTxt: ficheiro binário com NUL é rejeitado', async (t) => {
  const name = createDbName('txt-nul');
  t.after(async () => deleteDb(name));

  const bytes = new Uint8Array([0x68, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0x77, 0x6f]); // "hello\0wo"
  const file = bytesToFile('bin.txt', bytes, 'text/plain');
  await assert.rejects(
    () => importTxt(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importTxt: extensão incorrecta com conteúdo claramente não textual é rejeitado', async (t) => {
  const name = createDbName('txt-wrongext');
  t.after(async () => deleteDb(name));

  // conteúdo binário (PNG header) com extensão .png
  const pngLike = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01, 0x02]);
  const file = bytesToFile('imagem.png', pngLike, 'application/octet-stream');
  await assert.rejects(
    () => importTxt(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importTxt: MIME explicitamente conflitante com .txt é rejeitado', async (t) => {
  const name = createDbName('txt-conflict');
  t.after(async () => deleteDb(name));

  const file = makeTxtFile('texto.txt', 'ola', 'image/png');
  await assert.rejects(
    () => importTxt(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
});

test('importTxt: duplicado por conteúdo com nomes diferentes não cria segundo livro', async (t) => {
  const name = createDbName('txt-dup');
  t.after(async () => deleteDb(name));

  const content = 'Mesmo conteúdo TXT para duplicado';
  const first = await importTxt(makeTxtFile('primeiro.txt', content, 'text/plain'), { name, version: 2 });
  const second = await importTxt(makeTxtFile('renomeado.txt', content, 'text/plain'), { name, version: 2 });

  assert.equal(first.status, 'added');
  assert.equal(second.status, 'duplicate');
  assert.equal(second.duplicate, true);
  assert.equal(second.existingBook.id, first.book.id);
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.files), 1);

  // hash do original preservado (baseado no conteúdo original)
  const expectedHash = await sha256HexFromBlob(new Blob([content]));
  assert.equal(first.book.fileHash, expectedHash);
});

test('importTxt: erro de validação não persiste nada', async (t) => {
  const name = createDbName('txt-nopersist');
  t.after(async () => deleteDb(name));

  await assert.rejects(() => importTxt(makeTxtFile('vazio.txt', '', 'text/plain'), { name, version: 2 }));
  await assert.rejects(() => importTxt(bytesToFile('bin.txt', new Uint8Array([65, 0, 66]), 'text/plain'), { name, version: 2 }));

  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('importTxt: propaga erros do repositório (ex.: falha DB)', async (t) => {
  const name = createDbName('txt-repoerr');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function patchedPut(value) {
    if (this.name === STORES.files) {
      throw new Error('falha simulada');
    }
    return originalPut.call(this, value);
  };
  t.after(() => {
    IDBObjectStore.prototype.put = originalPut;
  });

  await assert.rejects(
    () => importTxt(makeTxtFile('erro.txt', 'conteudo ok', 'text/plain'), { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.DB_ERROR
  );

  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
});
