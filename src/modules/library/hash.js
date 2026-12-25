import { sha256 } from '@noble/hashes/sha2.js';

const DEFAULT_CHUNK_SIZE = 2 * 1024 * 1024; // 2 MiB

function toHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

async function readChunkAsUint8Array(blob, start, end) {
  const slice = blob.slice(start, end);
  if (typeof slice.arrayBuffer !== 'function') {
    throw new TypeError('Blob.slice().arrayBuffer() não está disponível neste ambiente.');
  }
  const buffer = await slice.arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Calcula SHA-256 de um File/Blob de forma incremental.
 * - usa @noble/hashes (API incremental)
 * - processa em blocos (2 MiB por defeito) via Blob.slice()
 * - nunca carrega o ficheiro inteiro para memória
 * - não depende de crypto.subtle / secure context
 *
 * @param {Blob} blob
 * @param {{ chunkSize?: number }} [options]
 * @returns {Promise<string>} hash hexadecimal (64 chars)
 */
export async function sha256HexFromBlob(blob, options = {}) {
  if (!blob || typeof blob.slice !== 'function' || typeof blob.size !== 'number') {
    throw new TypeError('sha256HexFromBlob: esperado um Blob/File.');
  }

  const chunkSize = Number.isInteger(options.chunkSize) && options.chunkSize > 0
    ? options.chunkSize
    : DEFAULT_CHUNK_SIZE;

  const hasher = sha256.create();
  const total = blob.size;

  for (let offset = 0; offset < total; offset += chunkSize) {
    const end = Math.min(offset + chunkSize, total);
    let chunk;
    try {
      chunk = await readChunkAsUint8Array(blob, offset, end);
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      throw new Error(`Falha ao ler o ficheiro para cálculo de hash: ${message}`);
    }
    hasher.update(chunk);
  }

  // Ficheiro vazio: nenhum chunk lido, mas o digest do estado inicial é válido.
  return toHex(hasher.digest());
}

export { DEFAULT_CHUNK_SIZE as SHA256_CHUNK_SIZE };
