import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { normalizeText, normalizeTitle, normalizeAuthor } from '../src/modules/library/normalize.js';
import { sha256HexFromBlob, SHA256_CHUNK_SIZE } from '../src/modules/library/hash.js';

function sha256HexReference(bytes) {
  return createHash('sha256').update(Buffer.from(bytes)).digest('hex');
}

test('normalizeText: minúsculas, remove diacríticos, trim e colapsa espaços', () => {
  assert.equal(normalizeText('  O Coração   das Trevas '), 'o coracao das trevas');
  assert.equal(normalizeText('JOSÉ SARAMAGO'), 'jose saramago');
  assert.equal(normalizeText('  Ação e Reação  '), 'acao e reacao');
});

test('normalizeText: casos vazios/nulos e espaços', () => {
  assert.equal(normalizeText(''), '');
  assert.equal(normalizeText('    '), '');
  assert.equal(normalizeText(null), '');
  assert.equal(normalizeText(undefined), '');
});

test('normalizeText: preserva pontuação e não remove palavras', () => {
  assert.equal(normalizeText('  Olá, Mundo!  —  Versão 2.0  '), 'ola, mundo! — versao 2.0');
});

test('normalizeTitle/normalizeAuthor usam a mesma normalização determinística', () => {
  const input = '  Álvares   de Azevedo ';
  assert.equal(normalizeTitle(input), 'alvares de azevedo');
  assert.equal(normalizeAuthor(input), 'alvares de azevedo');
  assert.equal(normalizeTitle(input), normalizeTitle(input));
});

test('SHA-256: ficheiro vazio', async () => {
  const blob = new Blob([]);
  const hash = await sha256HexFromBlob(blob);
  assert.equal(hash, 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(hash, sha256HexReference(new Uint8Array()));
});

test('SHA-256: ficheiro pequeno (vetor conhecido "abc")', async () => {
  const blob = new Blob(['abc']);
  const hash = await sha256HexFromBlob(blob);
  assert.equal(hash, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('SHA-256: mesmo conteúdo com nomes diferentes produz o mesmo hash', async () => {
  const content = new TextEncoder().encode('conteudo-identico');
  const a = new File([content], 'livro-a.txt', { type: 'text/plain' });
  const b = new File([content], 'livro-b-renomeado.txt', { type: 'text/plain' });
  const hashA = await sha256HexFromBlob(a);
  const hashB = await sha256HexFromBlob(b);
  assert.equal(hashA, hashB);
  assert.equal(hashA, sha256HexReference(content));
});

test('SHA-256: conteúdos diferentes produzem hashes diferentes', async () => {
  const a = await sha256HexFromBlob(new Blob(['conteudo A']));
  const b = await sha256HexFromBlob(new Blob(['conteudo B']));
  assert.notEqual(a, b);
});

test('SHA-256: ficheiro maior que 2 MiB é processado por blocos (sem leitura integral)', async () => {
  const total = SHA256_CHUNK_SIZE + 123;
  const bytes = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) bytes[i] = i % 251;

  const blob = new Blob([bytes]);
  const requestedSizes = [];
  const originalArrayBuffer = Blob.prototype.arrayBuffer;

  Blob.prototype.arrayBuffer = async function trackedArrayBuffer() {
    requestedSizes.push(this.size);
    return originalArrayBuffer.call(this);
  };

  try {
    const hash = await sha256HexFromBlob(blob);
    const expected = sha256HexReference(bytes);
    assert.equal(hash, expected);
    assert.ok(requestedSizes.length >= 2, `esperava >=2 leituras, obteve ${requestedSizes.length}`);
    assert.ok(
      requestedSizes.every((size) => size <= SHA256_CHUNK_SIZE),
      `leituras devem ser <= ${SHA256_CHUNK_SIZE}, obteve ${JSON.stringify(requestedSizes)}`
    );
    assert.ok(
      !requestedSizes.includes(total),
      'não deve ler o ficheiro inteiro numa única chamada'
    );
  } finally {
    Blob.prototype.arrayBuffer = originalArrayBuffer;
  }
});

test('SHA-256: erro de leitura é reportado', async () => {
  const broken = {
    size: 10,
    slice() {
      return {
        arrayBuffer() {
          return Promise.reject(new Error('disco indisponível'));
        }
      };
    }
  };

  await assert.rejects(
    () => sha256HexFromBlob(broken),
    /Falha ao ler o ficheiro para cálculo de hash: disco indisponível/
  );
});

test('SHA-256: rejeita entrada inválida', async () => {
  await assert.rejects(() => sha256HexFromBlob(null), /esperado um Blob\/File/);
  await assert.rejects(() => sha256HexFromBlob({}), /esperado um Blob\/File/);
});
