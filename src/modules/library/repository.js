import { STORES, runTransaction } from '../../services/db.js';
import { normalizeAuthor, normalizeTitle } from './normalize.js';
import { sha256HexFromBlob } from './hash.js';

export const LIBRARY_ERROR_CODES = Object.freeze({
  INVALID_DATA: 'INVALID_DATA',
  INVALID_FILE: 'INVALID_FILE',
  DUPLICATE_BOOK: 'DUPLICATE_BOOK',
  NOT_FOUND: 'NOT_FOUND',
  HASH_FAILED: 'HASH_FAILED',
  DB_ERROR: 'DB_ERROR',
  QUOTA_EXCEEDED: 'QUOTA_EXCEEDED'
});

export class LibraryError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'LibraryError';
    this.code = code;
    if (options.cause !== undefined) this.cause = options.cause;
    if (options.details !== undefined) this.details = options.details;
  }
}

function makeError(code, message, options) {
  return new LibraryError(code, message, options);
}

function isQuotaError(error) {
  if (!error) return false;
  const name = error.name || '';
  return name === 'QuotaExceededError' || error.code === 22;
}

function wrapDbError(error, fallbackMessage) {
  if (error instanceof LibraryError) return error;
  if (isQuotaError(error)) {
    return makeError(
      LIBRARY_ERROR_CODES.QUOTA_EXCEEDED,
      'Sem espaço de armazenamento disponível para guardar o livro.',
      { cause: error }
    );
  }
  return makeError(LIBRARY_ERROR_CODES.DB_ERROR, fallbackMessage, { cause: error });
}

function isBlobLike(value) {
  return !!value && typeof value === 'object' && typeof value.slice === 'function' && typeof value.size === 'number';
}

function asTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function assertNonEmptyString(value, fieldName) {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_DATA, `Campo inválido: ${fieldName}.`);
  }
  return value.trim();
}

function normalizeFormat(value) {
  const format = asTrimmedString(value).toLowerCase();
  if (!['pdf', 'epub', 'txt'].includes(format)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_DATA, 'Formato inválido.');
  }
  return format;
}

function normalizeMimeType(value, fallback = '') {
  const mime = asTrimmedString(value) || fallback;
  return mime || 'application/octet-stream';
}

function generateId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  // Último recurso (ambientes muito limitados): não criptograficamente forte, mas funcional.
  return `book-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function nowMs() {
  return Date.now();
}

function toBookMetadata(record) {
  if (!record) return null;
  const {
    id,
    title,
    titleNormalized,
    author,
    authorNormalized,
    format,
    mimeType,
    size,
    fileHash,
    addedAt,
    updatedAt
  } = record;
  return {
    id,
    title,
    titleNormalized,
    author,
    authorNormalized,
    format,
    mimeType,
    size,
    fileHash,
    addedAt,
    updatedAt
  };
}

function readAllByIndexRequest(store, indexName, key) {
  return store.index(indexName).getAll(key);
}

function deleteByIndex(store, indexName, key) {
  const index = store.index(indexName);
  const req = index.getAllKeys(key);
  req.onsuccess = () => {
    const keys = req.result || [];
    for (const recordKey of keys) {
      store.delete(recordKey);
    }
  };
  // erros propagam pela transacção (tx.onerror)
}

function validateAddBookInput(input) {
  if (!input || typeof input !== 'object') {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_DATA, 'Dados do livro inválidos.');
  }
  const title = assertNonEmptyString(input.title, 'title');
  const author = asTrimmedString(input.author);
  const format = normalizeFormat(input.format);
  const file = input.file;

  if (!isBlobLike(file)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Ficheiro do livro inválido.');
  }
  if (typeof file.size !== 'number' || file.size < 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Tamanho de ficheiro inválido.');
  }

  let cover = null;
  if (input.cover !== undefined && input.cover !== null) {
    if (!isBlobLike(input.cover)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Capa inválida.');
    }
    cover = input.cover;
  }

  const mimeType = normalizeMimeType(input.mimeType, typeof file.type === 'string' ? file.type : '');
  const coverMimeType = cover
    ? normalizeMimeType(input.coverMimeType, typeof cover.type === 'string' ? cover.type : 'image/jpeg')
    : null;

  return { title, author, format, file, cover, mimeType, coverMimeType };
}

function buildBookRecord({ title, author, format, mimeType, file, fileHash }) {
  const timestamp = nowMs();
  return {
    id: generateId(),
    title,
    titleNormalized: normalizeTitle(title),
    author,
    authorNormalized: normalizeAuthor(author),
    format,
    mimeType,
    size: file.size,
    fileHash,
    addedAt: timestamp,
    updatedAt: timestamp
  };
}

function makeDuplicateResult(existing) {
  return {
    status: 'duplicate',
    duplicate: true,
    book: toBookMetadata(existing),
    existingBook: toBookMetadata(existing)
  };
}

function makeAddedResult(book) {
  return {
    status: 'added',
    duplicate: false,
    book: toBookMetadata(book)
  };
}

export async function findBookByHash(fileHash, options = {}) {
  const hash = asTrimmedString(fileHash);
  if (!hash) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_DATA, 'Hash inválido.');
  }

  const outcome = { existing: null };
  try {
    await runTransaction(
      [STORES.books],
      'readonly',
      ({ store }) => {
        const req = readAllByIndexRequest(store(STORES.books), 'byFileHash', hash);
        req.onsuccess = () => {
          const matches = req.result || [];
          outcome.existing = matches.length > 0 ? matches[0] : null;
        };
      },
      options
    );
    return toBookMetadata(outcome.existing);
  } catch (error) {
    throw wrapDbError(error, 'Falha ao procurar livro por hash.');
  }
}

export async function addBook(input, options = {}) {
  const { title, author, format, file, cover, mimeType, coverMimeType } = validateAddBookInput(input);

  let fileHash;
  try {
    fileHash = await sha256HexFromBlob(file);
  } catch (error) {
    if (error instanceof LibraryError) throw error;
    throw makeError(LIBRARY_ERROR_CODES.HASH_FAILED, 'Falha ao calcular o hash do ficheiro.', { cause: error });
  }

  if (!fileHash || typeof fileHash !== 'string') {
    throw makeError(LIBRARY_ERROR_CODES.HASH_FAILED, 'Hash do ficheiro inválido.');
  }

  // Verificação rápida fora da transacção (evita trabalho desnecessário).
  const existingBefore = await findBookByHash(fileHash, options);
  if (existingBefore) {
    return makeDuplicateResult(existingBefore);
  }

  const record = buildBookRecord({ title, author, format, mimeType, file, fileHash });
  const fileRecord = {
    bookId: record.id,
    blob: file,
    mimeType,
    size: file.size
  };
  const coverRecord = cover
    ? {
        bookId: record.id,
        blob: cover,
        mimeType: coverMimeType
      }
    : null;

  const outcome = { duplicate: null, added: null, error: null };

  try {
    await runTransaction(
      [STORES.books, STORES.files, STORES.covers],
      'readwrite',
      ({ store, tx }) => {
        const booksStore = store(STORES.books);
        const filesStore = store(STORES.files);
        const coversStore = store(STORES.covers);

        // Verificação final dentro da transacção de escrita (anti-duplicado concorrente).
        const dupReq = readAllByIndexRequest(booksStore, 'byFileHash', fileHash);
        dupReq.onsuccess = () => {
          try {
            const matches = dupReq.result || [];
            if (matches.length > 0) {
              outcome.duplicate = matches[0];
              return;
            }
            booksStore.put(record);
            filesStore.put(fileRecord);
            if (coverRecord) {
              coversStore.put(coverRecord);
            }
            outcome.added = record;
          } catch (err) {
            outcome.error = err;
            try {
              tx.abort();
            } catch {
              // ignore
            }
          }
        };
      },
      options
    );

    if (outcome.error) throw outcome.error;
    if (outcome.duplicate) {
      return makeDuplicateResult(outcome.duplicate);
    }
    if (outcome.added) {
      return makeAddedResult(outcome.added);
    }

    // Caso defensivo: confirmar estado real.
    const existingAfter = await findBookByHash(fileHash, options);
    if (existingAfter) return makeDuplicateResult(existingAfter);
    throw makeError(LIBRARY_ERROR_CODES.DB_ERROR, 'Falha ao confirmar a gravação do livro.');
  } catch (error) {
    if (outcome.error) {
      throw wrapDbError(outcome.error, 'Falha ao guardar o livro na base de dados.');
    }
    throw wrapDbError(error, 'Falha ao guardar o livro na base de dados.');
  }
}

export async function getBookById(id, options = {}) {
  const bookId = asTrimmedString(id);
  if (!bookId) return null;

  const outcome = { record: null };
  try {
    await runTransaction(
      [STORES.books],
      'readonly',
      ({ store }) => {
        const req = store(STORES.books).get(bookId);
        req.onsuccess = () => {
          outcome.record = req.result || null;
        };
      },
      options
    );
    return toBookMetadata(outcome.record);
  } catch (error) {
    throw wrapDbError(error, 'Falha ao obter o livro.');
  }
}

export async function getBookFile(bookId, options = {}) {
  const id = asTrimmedString(bookId);
  if (!id) return null;

  const outcome = { record: null };
  try {
    await runTransaction(
      [STORES.files],
      'readonly',
      ({ store }) => {
        const req = store(STORES.files).get(id);
        req.onsuccess = () => {
          outcome.record = req.result || null;
        };
      },
      options
    );
    if (!outcome.record) return null;
    return {
      bookId: outcome.record.bookId,
      blob: outcome.record.blob,
      mimeType: outcome.record.mimeType,
      size: outcome.record.size
    };
  } catch (error) {
    throw wrapDbError(error, 'Falha ao obter o ficheiro do livro.');
  }
}

export async function getBookCover(bookId, options = {}) {
  const id = asTrimmedString(bookId);
  if (!id) return null;

  const outcome = { record: null };
  try {
    await runTransaction(
      [STORES.covers],
      'readonly',
      ({ store }) => {
        const req = store(STORES.covers).get(id);
        req.onsuccess = () => {
          outcome.record = req.result || null;
        };
      },
      options
    );
    if (!outcome.record) return null;
    return {
      bookId: outcome.record.bookId,
      blob: outcome.record.blob,
      mimeType: outcome.record.mimeType
    };
  } catch (error) {
    throw wrapDbError(error, 'Falha ao obter a capa do livro.');
  }
}

function compareStrings(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, { sensitivity: 'base', numeric: true });
}

function normalizeSort(sortBy) {
  return sortBy === 'addedAt' ? 'addedAt' : 'title';
}

function normalizeOrder(order) {
  return order === 'desc' ? 'desc' : 'asc';
}

function sortBooks(records, sortBy, order) {
  const field = normalizeSort(sortBy);
  const direction = normalizeOrder(order) === 'desc' ? -1 : 1;

  return [...records].sort((a, b) => {
    let cmp = 0;
    if (field === 'addedAt') {
      const av = typeof a.addedAt === 'number' ? a.addedAt : 0;
      const bv = typeof b.addedAt === 'number' ? b.addedAt : 0;
      cmp = av === bv ? 0 : av < bv ? -1 : 1;
    } else {
      cmp = compareStrings(a.titleNormalized || normalizeTitle(a.title || ''), b.titleNormalized || normalizeTitle(b.title || ''));
      if (cmp === 0) {
        cmp = compareStrings(a.title || '', b.title || '');
      }
    }
    if (cmp === 0) {
      cmp = compareStrings(a.title || '', b.title || '');
    }
    if (cmp === 0) {
      cmp = String(a.id || '').localeCompare(String(b.id || ''));
    }
    return cmp * direction;
  });
}

export async function listBooks(params = {}, options = {}) {
  const sortBy = normalizeSort(params.sortBy);
  const order = normalizeOrder(params.order);
  const outcome = { records: [] };

  try {
    await runTransaction(
      [STORES.books],
      'readonly',
      ({ store }) => {
        const req = store(STORES.books).getAll();
        req.onsuccess = () => {
          outcome.records = Array.isArray(req.result) ? req.result : [];
        };
      },
      options
    );
    return sortBooks(outcome.records, sortBy, order).map(toBookMetadata);
  } catch (error) {
    throw wrapDbError(error, 'Falha ao listar livros.');
  }
}

export async function searchBooks(query, params = {}, options = {}) {
  const q = normalizeTitle(query);
  const sortBy = normalizeSort(params.sortBy);
  const order = normalizeOrder(params.order);
  const outcome = { records: [] };

  try {
    await runTransaction(
      [STORES.books],
      'readonly',
      ({ store }) => {
        const req = store(STORES.books).getAll();
        req.onsuccess = () => {
          outcome.records = Array.isArray(req.result) ? req.result : [];
        };
      },
      options
    );

    const filtered = q
      ? outcome.records.filter((book) => {
          const title = typeof book.titleNormalized === 'string' ? book.titleNormalized : normalizeTitle(book.title || '');
          const author = typeof book.authorNormalized === 'string' ? book.authorNormalized : normalizeAuthor(book.author || '');
          return title.includes(q) || author.includes(q);
        })
      : outcome.records;

    return sortBooks(filtered, sortBy, order).map(toBookMetadata);
  } catch (error) {
    throw wrapDbError(error, 'Falha ao pesquisar livros.');
  }
}

export async function deleteBook(id, options = {}) {
  const bookId = asTrimmedString(id);
  if (!bookId) {
    return { status: 'not_found', deleted: false, bookId: id ?? null };
  }

  const outcome = { existed: false };

  try {
    await runTransaction(
      [STORES.books, STORES.files, STORES.covers, STORES.bookmarks, STORES.progress],
      'readwrite',
      ({ store }) => {
        const booksStore = store(STORES.books);
        const filesStore = store(STORES.files);
        const coversStore = store(STORES.covers);
        const bookmarksStore = store(STORES.bookmarks);
        const progressStore = store(STORES.progress);

        const getReq = booksStore.get(bookId);
        getReq.onsuccess = () => {
          const existing = getReq.result;
          if (!existing) {
            outcome.existed = false;
            return;
          }
          outcome.existed = true;
          booksStore.delete(bookId);
          filesStore.delete(bookId);
          coversStore.delete(bookId);
          deleteByIndex(bookmarksStore, 'byBook', bookId);
          deleteByIndex(progressStore, 'byBook', bookId);
        };
      },
      options
    );

    if (!outcome.existed) {
      return { status: 'not_found', deleted: false, bookId };
    }

    // Confirmação defensiva do estado real.
    const stillThere = await getBookById(bookId, options);
    if (stillThere) {
      throw makeError(LIBRARY_ERROR_CODES.DB_ERROR, 'Falha ao confirmar a eliminação do livro.');
    }

    return { status: 'deleted', deleted: true, bookId };
  } catch (error) {
    throw wrapDbError(error, 'Falha ao eliminar o livro.');
  }
}
