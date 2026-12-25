import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

import { closeDatabase, openDatabase, requestToPromise, transactionDone, STORES } from '../src/services/db.js';
import { importPdf } from '../src/modules/library/importers/pdf.js';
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

function makePdfBytes(body = '1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', extraHeader = '') {
  const text = `%PDF-1.4\n${extraHeader}${body}`;
  return new TextEncoder().encode(text);
}

function makePdfFile(name, bytes = makePdfBytes(), type = 'application/pdf') {
  return new File([bytes], name, { type });
}

function makePdfWithInfo(infoContent, name = 'doc.pdf', type = 'application/pdf') {
  const body = `1 0 obj\n<< ${infoContent} >>\nendobj\ntrailer\n<< /Info 1 0 R >>\n%%EOF\n`;
  return makePdfFile(name, makePdfBytes(body), type);
}

async function countStore(name, storeName) {
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([storeName], 'readonly');
  const count = await requestToPromise(tx.objectStore(storeName).count());
  await transactionDone(tx);
  return count;
}

test('importPdf: importa PDF válido e persiste metadados/ficheiro original', async (t) => {
  const name = createDbName('pdf-basic');
  t.after(async () => deleteDb(name));

  const bytes = makePdfBytes();
  const file = makePdfFile('O Meu Livro.pdf', bytes, 'application/pdf');
  const result = await importPdf(file, { name, version: 2 });

  assert.equal(result.status, 'added');
  assert.equal(result.duplicate, false);
  assert.equal(result.book.title, 'O Meu Livro');
  assert.equal(result.book.author, '');
  assert.equal(result.book.format, 'pdf');
  assert.equal(result.book.mimeType, 'application/pdf');
  assert.equal(result.book.size, bytes.length);
  assert.match(result.book.fileHash, /^[a-f0-9]{64}$/);

  const stored = await getBookById(result.book.id, { name, version: 2 });
  assert.deepEqual(stored, result.book);

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes], [...bytes]); // preservado byte a byte
  assert.equal(storedFile.mimeType, 'application/pdf');

  const all = await listBooks({}, { name, version: 2 });
  assert.equal(all.length, 1);
});

test('importPdf: extrai Title e Author quando presentes', async (t) => {
  const name = createDbName('pdf-meta');
  t.after(async () => deleteDb(name));

  const file = makePdfWithInfo('/Title (O Título) /Author (A Autora)');
  const result = await importPdf(file, { name, version: 2 });

  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'O Título');
  assert.equal(result.book.author, 'A Autora');
});

test('importPdf: extrai apenas Title quando Author ausente', async (t) => {
  const name = createDbName('pdf-title-only');
  t.after(async () => deleteDb(name));

  const file = makePdfWithInfo('/Title (Somente Titulo)');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'Somente Titulo');
  assert.equal(result.book.author, '');
});

test('importPdf: extrai apenas Author quando Title ausente', async (t) => {
  const name = createDbName('pdf-author-only');
  t.after(async () => deleteDb(name));

  const file = makePdfWithInfo('/Author (Pessoa)');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'doc'); // fallback nome sem .pdf
  assert.equal(result.book.author, 'Pessoa');
});

test('importPdf: descodifica escapes comuns em strings PDF literais', async (t) => {
  const name = createDbName('pdf-escapes');
  t.after(async () => deleteDb(name));

  // \( \) \\ \n e octal \351 = é
  const file = makePdfWithInfo('/Title (Ol\\341 \\(Mundo\\) \\\\ Test) /Author (Lin\\nha)');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'Olá (Mundo) \\ Test');
  assert.equal(result.book.author, 'Lin ha'.replace(' ', '\n'));
});

test('importPdf: extrai valor hexadecimal (hex string)', async (t) => {
  const name = createDbName('pdf-hex');
  t.after(async () => deleteDb(name));

  // "Hello" em hex
  const file = makePdfWithInfo('/Title <48656C6C6F> /Author <4175746F72>');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'Hello');
  assert.equal(result.book.author, 'Autor');
});

test('importPdf: extrai hex string UTF-16BE com BOM', async (t) => {
  const name = createDbName('pdf-hex-utf16');
  t.after(async () => deleteDb(name));

  // FEFF + "Olá" em UTF-16BE: O=004F, l=006C, á=00E1
  const file = makePdfWithInfo('/Title <FEFF004F006C00E1>');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'Olá');
});

test('importPdf: metadados ausentes usam fallback do nome do ficheiro', async (t) => {
  const name = createDbName('pdf-fallback-name');
  t.after(async () => deleteDb(name));

  const bytes = makePdfBytes();
  const file = makePdfFile('Relatorio Final.pdf', bytes, 'application/pdf');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'Relatorio Final');
  assert.equal(result.book.author, '');
});

test('importPdf: nome indisponível usa "Sem título"', async (t) => {
  const name = createDbName('pdf-noname');
  t.after(async () => deleteDb(name));

  const bytes = makePdfBytes();
  const blob = new Blob([bytes], { type: 'application/pdf' }); // sem nome
  const result = await importPdf(blob, { name, version: 2 });
  assert.equal(result.book.title, 'Sem título');
  assert.equal(result.book.author, '');
});

test('importPdf: metadados malformados/corrompidos não invalidam PDF válido', async (t) => {
  const name = createDbName('pdf-badmeta');
  t.after(async () => deleteDb(name));

  // Title malformado (sem fecho), Author válido
  const file = makePdfWithInfo('/Title (Sem fecho /Author (Autor Ok)');
  const result = await importPdf(file, { name, version: 2 });
  // Title malformado => fallback nome ficheiro; Author pode ou não ser extraído dependendo do parse.
  assert.equal(result.book.title, 'doc');
  // o importante é não lançar erro e importar o PDF
  assert.equal(result.status, 'added');
});

test('importPdf: metadados excessivamente longos usam fallback', async (t) => {
  const name = createDbName('pdf-longmeta');
  t.after(async () => deleteDb(name));

  const longTitle = 'A'.repeat(600);
  const file = makePdfWithInfo(`/Title (${longTitle}) /Author (Ok)`, 'nome.pdf');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.book.title, 'nome'); // fallback
  assert.equal(result.book.author, 'Ok');
});

test('importPdf: MIME vazio ou application/octet-stream aceite quando assinatura é válida', async (t) => {
  const name = createDbName('pdf-mime-generic');
  t.after(async () => deleteDb(name));

  const r1 = await importPdf(makePdfFile('a.pdf', makePdfBytes('a'), ''), { name, version: 2 });
  assert.equal(r1.status, 'added');
  const r2 = await importPdf(makePdfFile('b.pdf', makePdfBytes('b'), 'application/octet-stream'), { name, version: 2 });
  assert.equal(r2.status, 'added');

  assert.equal(await countStore(name, STORES.books), 2);
});

test('importPdf: extensão incorrecta mas assinatura PDF válida e MIME genérico é aceite', async (t) => {
  const name = createDbName('pdf-wrong-ext');
  t.after(async () => deleteDb(name));

  // nome .bin mas conteúdo PDF válido e mime genérico => assinatura manda
  const file = makePdfFile('arquivo.bin', makePdfBytes(), 'application/octet-stream');
  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.format, 'pdf');
  assert.equal(result.book.title, 'arquivo.bin'); // sem .pdf para remover, usa nome limpo
});

test('importPdf: rejeita ficheiro sem assinatura PDF', async (t) => {
  const name = createDbName('pdf-nosig');
  t.after(async () => deleteDb(name));

  const file = makePdfFile('fake.pdf', new TextEncoder().encode('NOT A PDF at all'), 'application/pdf');
  await assert.rejects(
    () => importPdf(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importPdf: rejeita assinatura PDF inválida/truncada', async (t) => {
  const name = createDbName('pdf-trunc');
  t.after(async () => deleteDb(name));

  const file = makePdfFile('trunc.pdf', new TextEncoder().encode('%PD'), 'application/pdf');
  await assert.rejects(
    () => importPdf(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
});

test('importPdf: rejeita PDF vazio', async (t) => {
  const name = createDbName('pdf-empty');
  t.after(async () => deleteDb(name));

  const file = makePdfFile('vazio.pdf', new Uint8Array(0), 'application/pdf');
  await assert.rejects(
    () => importPdf(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
});

test('importPdf: rejeita ficheiro binário que não seja PDF', async (t) => {
  const name = createDbName('pdf-bin');
  t.after(async () => deleteDb(name));

  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]); // PNG
  const file = new File([bytes], 'img.pdf', { type: 'application/octet-stream' });
  await assert.rejects(
    () => importPdf(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
});

test('importPdf: rejeita MIME explicitamente incompatível', async (t) => {
  const name = createDbName('pdf-badmime');
  t.after(async () => deleteDb(name));

  const file = makePdfFile('doc.pdf', makePdfBytes(), 'image/png');
  await assert.rejects(
    () => importPdf(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
});

test('importPdf: rejeita extensão incorrecta com conteúdo não-PDF (sem assinatura)', async (t) => {
  const name = createDbName('pdf-wrong-no-sig');
  t.after(async () => deleteDb(name));

  const file = new File([new TextEncoder().encode('just text')], 'notes.txt', { type: 'text/plain' });
  await assert.rejects(
    () => importPdf(file, { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE
  );
});

test('importPdf: rejeita entrada inválida', async (t) => {
  const name = createDbName('pdf-invalid');
  t.after(async () => deleteDb(name));

  await assert.rejects(() => importPdf(null, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  await assert.rejects(() => importPdf({}, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importPdf: duplicado por conteúdo com nomes diferentes não cria segundo livro', async (t) => {
  const name = createDbName('pdf-dup');
  t.after(async () => deleteDb(name));

  const bytes = makePdfBytes('same content');
  const first = await importPdf(makePdfFile('primeiro.pdf', bytes, 'application/pdf'), { name, version: 2 });
  const second = await importPdf(makePdfFile('renomeado.pdf', bytes, 'application/pdf'), { name, version: 2 });

  assert.equal(first.status, 'added');
  assert.equal(second.status, 'duplicate');
  assert.equal(second.duplicate, true);
  assert.equal(second.existingBook.id, first.book.id);
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.files), 1);

  const expectedHash = await sha256HexFromBlob(new Blob([bytes]));
  assert.equal(first.book.fileHash, expectedHash);
});

test('importPdf: conteúdos PDF diferentes criam livros diferentes', async (t) => {
  const name = createDbName('pdf-diff');
  t.after(async () => deleteDb(name));

  const a = await importPdf(makePdfFile('a.pdf', makePdfBytes('content A')), { name, version: 2 });
  const b = await importPdf(makePdfFile('b.pdf', makePdfBytes('content B')), { name, version: 2 });

  assert.equal(a.status, 'added');
  assert.equal(b.status, 'added');
  assert.notEqual(a.book.id, b.book.id);
  assert.equal(await countStore(name, STORES.books), 2);
});

test('importPdf: preserva bytes originais do PDF (byte a byte)', async (t) => {
  const name = createDbName('pdf-bytes');
  t.after(async () => deleteDb(name));

  const bytes = makePdfBytes('conteúdo com acentuação: ção\n%binary-like:\x00notreallybuttext');
  // garantir que tem a assinatura mesmo sendo "texto"; makePdfBytes já põe %PDF-
  const file = makePdfFile('bytes.pdf', bytes, 'application/pdf');
  const result = await importPdf(file, { name, version: 2 });

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes], [...bytes]);
});

test('importPdf: validação de assinatura lê apenas prefixo limitado (não o ficheiro inteiro)', async (t) => {
  const name = createDbName('pdf-sig-limited');
  t.after(async () => deleteDb(name));

  const header = new TextEncoder().encode('%PDF-1.4\n');
  const bigTail = new Uint8Array(300 * 1024).fill(0x20); // 300KB
  const bytes = new Uint8Array(header.length + bigTail.length);
  bytes.set(header, 0);
  bytes.set(bigTail, header.length);
  const file = makePdfFile('grande.pdf', bytes, 'application/pdf');

  const ranges = [];
  const originalSlice = Blob.prototype.slice;
  Blob.prototype.slice = function trackedSlice(start = 0, end = this.size, ...rest) {
    ranges.push({ start, end: end === undefined ? this.size : end, size: this.size });
    return originalSlice.call(this, start, end, ...rest);
  };
  t.after(() => { Blob.prototype.slice = originalSlice; });

  const result = await importPdf(file, { name, version: 2 });
  assert.equal(result.status, 'added');

  // A primeira leitura (assinatura) deve ser limitada ao prefixo (<= 1024 bytes lidos a partir do 0).
  const signatureRead = ranges.find((r) => r.start === 0 && r.end <= 1024);
  assert.ok(signatureRead, `esperava leitura de prefixo <= 1024 bytes, ranges: ${JSON.stringify(ranges.slice(0, 6))}`);
  // Nenhuma leitura deve pedir o ficheiro inteiro num único slice para validação da assinatura.
  // (o hash do repositório lerá por blocos próprios; aqui garantimos que existe o prefixo pequeno)
});

test('importPdf: erro de validação não persiste nada', async (t) => {
  const name = createDbName('pdf-nopersist');
  t.after(async () => deleteDb(name));

  await assert.rejects(() => importPdf(makePdfFile('bad.pdf', new TextEncoder().encode('nope'), 'application/pdf'), { name, version: 2 }));
  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('importPdf: propaga erros do repositório (ex.: falha DB)', async (t) => {
  const name = createDbName('pdf-repoerr');
  t.after(async () => deleteDb(name));

  await openDatabase({ name, version: 2 });
  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function patchedPut(value) {
    if (this.name === STORES.files) {
      throw new Error('falha simulada');
    }
    return originalPut.call(this, value);
  };
  t.after(() => { IDBObjectStore.prototype.put = originalPut; });

  await assert.rejects(
    () => importPdf(makePdfFile('ok.pdf', makePdfBytes('conteudo'), 'application/pdf'), { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.DB_ERROR
  );

  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
});
