import { unzipSync, strFromU8 } from 'fflate';
import { addBook, LibraryError, LIBRARY_ERROR_CODES } from '../repository.js';

const EPUB_FORMAT = 'epub';
const EPUB_MIME_TYPE = 'application/epub+zip';
const MIMETYPE_PATH = 'mimetype';
const CONTAINER_PATH = 'META-INF/container.xml';
const MAX_METADATA_LENGTH = 500;

// Limites de segurança (descompressão): protegem contra ZIP bombs/entradas maliciosas.
// São limites do conteúdo descomprimido de entradas internas específicas, NÃO do tamanho
// do ficheiro EPUB original (livros legítimos grandes continuam permitidos).
const MAX_CONTAINER_XML_BYTES = 1024 * 1024; // 1 MiB (container.xml é pequeno por spec)
const MAX_OPF_BYTES = 8 * 1024 * 1024; // 8 MiB (OPF pode ser grande em ebooks complexos)
const MAX_COVER_BYTES = 20 * 1024 * 1024; // 20 MiB (capa de alta resolução)
const MAX_COMPRESSION_RATIO = 200; // guarda simples contra expansão absurda

function makeError(code, message, options) {
  return new LibraryError(code, message, options);
}

function isBlobLike(value) {
  return !!value && typeof value === 'object' && typeof value.slice === 'function' && typeof value.size === 'number';
}

function getFileName(file) {
  if (file && typeof file.name === 'string') return file.name;
  return '';
}

function getMimeType(file) {
  if (file && typeof file.type === 'string') return file.type.trim().toLowerCase();
  return '';
}

function hasEpubExtension(name) {
  return /\.epub$/i.test(name.trim());
}

function isEpubMimeType(mime) {
  return mime === 'application/epub+zip';
}

function isGenericMimeType(mime) {
  return !mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream';
}

function validateEpubNameOrMime(file) {
  const name = getFileName(file);
  const mime = getMimeType(file);

  if (name && !hasEpubExtension(name)) {
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
    const knownNonEpubExt = ['.txt', '.pdf', '.png', '.jpg', '.jpeg', '.gif', '.zip', '.docx', '.mp3', '.mp4', '.bin', '.exe'];
    if (ext && knownNonEpubExt.includes(ext) && !isEpubMimeType(mime) && !isGenericMimeType(mime)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um EPUB válido.');
    }
    if (ext && ext !== '.epub' && !isGenericMimeType(mime) && !isEpubMimeType(mime)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um EPUB válido.');
    }
    // extensão não-epub com mime genérico/vazio: deixa validação estrutural decidir.
  }

  if (mime && !isGenericMimeType(mime) && !isEpubMimeType(mime)) {
    if (hasEpubExtension(name)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não corresponde a um EPUB válido.');
    }
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um EPUB válido.');
  }

  const acceptable = hasEpubExtension(name) || isEpubMimeType(mime) || isGenericMimeType(mime) || (!name && !mime);
  if (!acceptable) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um EPUB válido.');
  }
}

async function readZipBytes(file) {
  try {
    const buffer = await file.arrayBuffer();
    return new Uint8Array(buffer);
  } catch (error) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível ler o ficheiro EPUB.', { cause: error });
  }
}

function readU16(bytes, offset) {
  if (offset < 0 || offset + 2 > bytes.length) return -1;
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes, offset) {
  if (offset < 0 || offset + 4 > bytes.length) return -1;
  return ((bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | ((bytes[offset + 3] << 24))) >>> 0);
}

function bytesEqualAscii(bytes, start, end, expected) {
  if (start < 0 || end > bytes.length || (end - start) !== expected.length) return false;
  for (let i = 0; i < expected.length; i += 1) {
    if (bytes[start + i] !== expected.charCodeAt(i)) return false;
  }
  return true;
}

function findEocdOffset(bytes) {
  // EOCD record mínimo: 22 bytes; comentário máximo: 65535.
  const min = Math.max(0, bytes.length - 22 - 65535);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (readU32(bytes, i) === 0x06054b50) {
      const commentLen = readU16(bytes, i + 20);
      if (commentLen >= 0 && i + 22 + commentLen <= bytes.length) return i;
    }
  }
  return -1;
}

function listCentralDirectoryEntries(zipBytes) {
  const eocd = findEocdOffset(zipBytes);
  if (eocd < 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB não é um ZIP válido.');
  }
  const totalEntries = readU16(zipBytes, eocd + 10);
  const cdSize = readU32(zipBytes, eocd + 12);
  const cdOffset = readU32(zipBytes, eocd + 16);
  if (totalEntries < 0 || cdSize < 0 || cdOffset < 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB não é um ZIP válido.');
  }
  // ZIP64 básico: se valores sentinela, recusamos validar estrutura ZIP64 complexa aqui
  // e deixamos o unzipSync falhar/validar; mas não marcamos como válido antes da verificação do mimetype.
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    return { entries: null, zip64: true, totalEntries };
  }
  if (cdOffset + cdSize > zipBytes.length) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está corrompido.');
  }

  const entries = [];
  let offset = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (readU32(zipBytes, offset) !== 0x02014b50) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está corrompido.');
    }
    const flags = readU16(zipBytes, offset + 8);
    const compression = readU16(zipBytes, offset + 10);
    const compressedSize = readU32(zipBytes, offset + 20);
    const originalSize = readU32(zipBytes, offset + 24);
    const nameLen = readU16(zipBytes, offset + 28);
    const extraLen = readU16(zipBytes, offset + 30);
    const commentLen = readU16(zipBytes, offset + 32);
    const localHeaderOffset = readU32(zipBytes, offset + 42);
    if ([flags, compression, compressedSize, originalSize, nameLen, extraLen, commentLen, localHeaderOffset].some((n) => n < 0)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está corrompido.');
    }
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > zipBytes.length) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está corrompido.');
    }
    const name = strFromU8(zipBytes.slice(nameStart, nameEnd));
    entries.push({ name, flags, compression, compressedSize, originalSize, nameLen, extraLen, commentLen, localHeaderOffset });
    offset = nameEnd + extraLen + commentLen;
  }
  return { entries, zip64: false, totalEntries };
}

function validateMimetypeEntryStrict(zipBytes) {
  // Especificação EPUB/ODF: 'mimetype' deve ser a PRIMEIRA entrada no ZIP,
  // sem compressão (STORED, method 0), sem campo extra no cabeçalho local,
  // e o conteúdo deve ser exactamente "application/epub+zip" (20 bytes).
  if (readU32(zipBytes, 0) !== 0x04034b50) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB não é um ZIP válido.');
  }
  const generalPurposeFlag = readU16(zipBytes, 6);
  const compression = readU16(zipBytes, 8);
  const compressedSize = readU32(zipBytes, 18);
  const originalSize = readU32(zipBytes, 22);
  const nameLen = readU16(zipBytes, 26);
  const extraLen = readU16(zipBytes, 28);

  if ([generalPurposeFlag, compression, compressedSize, originalSize, nameLen, extraLen].some((n) => n < 0)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está corrompido.');
  }
  if (nameLen !== MIMETYPE_PATH.length) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'A entrada mimetype do EPUB é inválida ou não é a primeira.');
  }
  const nameStart = 30;
  const nameEnd = nameStart + nameLen;
  if (!bytesEqualAscii(zipBytes, nameStart, nameEnd, MIMETYPE_PATH)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'A entrada mimetype do EPUB deve ser a primeira no ZIP.');
  }
  if (compression !== 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'A entrada mimetype do EPUB deve estar sem compressão (STORE).');
  }
  if (extraLen !== 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'A entrada mimetype do EPUB não deve ter campo extra.');
  }
  // Sem data descriptor para mimetype (bit 3) e sem flags inesperadas que alterem conteúdo.
  if ((generalPurposeFlag & 0x0008) !== 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'A entrada mimetype do EPUB tem flags inválidas.');
  }

  const expected = EPUB_MIME_TYPE;
  const dataStart = nameEnd + extraLen;
  const dataEnd = dataStart + expected.length;
  if (originalSize !== expected.length || compressedSize !== expected.length) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O conteúdo do mimetype EPUB é inválido.');
  }
  if (dataEnd > zipBytes.length) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está corrompido.');
  }
  if (!bytesEqualAscii(zipBytes, dataStart, dataEnd, expected)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O conteúdo do mimetype EPUB é inválido.');
  }
}

function ensureSafeDeclaredSize(name, originalSize, compressedSize, maxBytes, label) {
  if (!Number.isFinite(originalSize) || originalSize < 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} tem tamanho inválido.`);
  }
  if (originalSize > maxBytes) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} excede o limite de segurança permitido.`);
  }
  if (Number.isFinite(compressedSize) && compressedSize > 0 && originalSize / compressedSize > MAX_COMPRESSION_RATIO && originalSize > 1024 * 1024) {
    // Guarda contra expansão absurda (zip bomb). Só aplica quando descomprimido é >1MiB.
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} tem uma taxa de compressão suspeita.`);
  }
}

function findEntryByName(entries, name) {
  if (!entries) return null;
  const matches = entries.filter((e) => e.name === name);
  if (matches.length > 1) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `O EPUB contém entradas duplicadas inválidas (${name}).`);
  }
  return matches[0] || null;
}

function validateDeclaredEntrySafety(entries, name, maxBytes, label, { required = false } = {}) {
  if (!entries) {
    // ZIP64/sem central dir parseável: não conseguimos pré-validar tamanho declarado aqui.
    // Mantemos limite pós-descompressão no resultado real.
    return null;
  }
  const entry = findEntryByName(entries, name);
  if (!entry) {
    if (required) return null; // ausência tratada pelo fluxo normal
    return null;
  }
  ensureSafeDeclaredSize(entry.name, entry.originalSize, entry.compressedSize, maxBytes, label);
  return entry;
}

function unzipSelected(zipBytes, wantedNames, limitsByName = {}) {
  const wanted = new Set(wantedNames);
  try {
    return unzipSync(zipBytes, {
      filter(file) {
        // fflate (v0.8.4): o filtro é avaliado por entrada do central directory e a
        // descompressão/leitura do payload só acontece para entradas em que o filtro devolve
        // true (ver node_modules/fflate/esm/browser.js: unzipSync). Entradas excluídas não
        // são descomprimidas para o resultado. Comprovado também por teste: payload comprimido
        // corrompido numa entrada excluída não provoca erro; se incluída, provoca.
        if (!wanted.has(file.name)) return false;

        // Defesa em profundidade (também cobre ZIP64 onde o pré-scan do central dir pode ser limitado):
        // rejeita tamanhos declarados suspeitos antes de descomprimir a entrada seleccionada.
        const limit = limitsByName[file.name];
        if (limit) {
          const original = typeof file.originalSize === 'number' ? file.originalSize : -1;
          const compressed = typeof file.size === 'number' ? file.size : -1;
          if (!Number.isFinite(original) || original < 0 || original > limit.maxBytes) return false;
          if (Number.isFinite(compressed) && compressed > 0 && original / compressed > MAX_COMPRESSION_RATIO && original > 1024 * 1024) {
            return false;
          }
        }
        return true;
      }
    });
  } catch (error) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB não é um ZIP válido ou está corrompido.', { cause: error });
  }
}
function getEntry(entries, path) {
  if (!entries || typeof entries !== 'object') return null;
  const value = entries[path];
  return value instanceof Uint8Array ? value : null;
}

function enforceDecompressedLimit(bytes, maxBytes, label) {
  if (bytes instanceof Uint8Array && bytes.length > maxBytes) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} excede o limite de segurança permitido.`);
  }
  return bytes;
}

function decodeUtf8(bytes, label) {
  try {
    return strFromU8(bytes);
  } catch (error) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `Não foi possível descodificar ${label}.`, { cause: error });
  }
}

function getDomParser() {
  const Parser = globalThis.DOMParser;
  if (typeof Parser !== 'function') {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível validar o EPUB neste ambiente (DOMParser indisponível).');
  }
  return new Parser();
}

function parseXml(xmlText, label) {
  const parser = getDomParser();
  let doc;
  try {
    doc = parser.parseFromString(xmlText, 'application/xml');
  } catch (error) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} inválido.`, { cause: error });
  }
  if (!doc || !doc.documentElement) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} inválido.`);
  }
  // DOMParser marca erros com <parsererror>
  const parserErrors = doc.getElementsByTagName('parsererror');
  if (parserErrors && parserErrors.length > 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} inválido.`);
  }
  // Alguns ambientes usam namespace diferente
  if (doc.documentElement.localName === 'parsererror' || doc.documentElement.nodeName === 'parsererror') {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, `${label} inválido.`);
  }
  return doc;
}

function isSafeRelativePath(path) {
  if (typeof path !== 'string') return false;
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (trimmed.includes('\0')) return false;
  // Rejeita URLs/esquemas absolutos e caminhos absolutos
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return false;
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  // Normaliza separadores para validação
  const normalized = trimmed.replace(/\\/g, '/');
  const parts = normalized.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    // permite vazio apenas se for por barra final redundante? melhor rejeitar segmentos vazios internos.
    // mas '' aparece quando há '//' - rejeitar.
    // '.' e '..' rejeitar. segmento vazio no fim (barra final) também não é esperado para ficheiro.
    return false;
  }
  return true;
}

function normalizeZipPath(path) {
  return path.trim().replace(/\\/g, '/');
}

function resolveRelativePath(baseFilePath, href) {
  if (typeof href !== 'string') return '';
  const raw = href.trim();
  if (!raw) return '';
  // remove fragmento/query
  const noFrag = raw.split('#')[0].split('?')[0];
  if (!noFrag) return '';
  // caminhos absolutos/URLs não permitidos
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(noFrag)) return '';
  if (noFrag.startsWith('/') || noFrag.startsWith('\\')) return '';
  const baseDir = baseFilePath.includes('/') ? baseFilePath.slice(0, baseFilePath.lastIndexOf('/') + 1) : '';
  const combined = (baseDir + noFrag).replace(/\\/g, '/');
  const parts = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (parts.length === 0) return ''; // traversal para fora da raiz
      parts.pop();
      continue;
    }
    parts.push(part);
  }
  return parts.join('/');
}

function getTextContent(node) {
  if (!node) return '';
  const text = typeof node.textContent === 'string' ? node.textContent : '';
  return text;
}

function cleanMetadataValue(value) {
  if (typeof value !== 'string') return '';
  let cleaned = value.replace(/^\uFEFF/, '').replace(/\u0000/g, '');
  cleaned = cleaned.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  return cleaned;
}

function isAcceptableMetadataValue(value) {
  if (!value) return false;
  if (value.length > MAX_METADATA_LENGTH) return false;
  if (!/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/.test(value)) return false;
  return true;
}

function childElementsByLocalName(node, localName) {
  if (!node) return [];
  const out = [];
  const children = node.children ? Array.from(node.children) : Array.from(node.childNodes || []).filter((n) => n.nodeType === 1);
  for (const child of children) {
    const ln = child.localName || child.nodeName || '';
    if (String(ln).toLowerCase() === localName.toLowerCase()) out.push(child);
  }
  return out;
}

function descendantsByLocalName(docOrEl, localName) {
  const out = [];
  const all = docOrEl.getElementsByTagName ? Array.from(docOrEl.getElementsByTagName('*')) : [];
  for (const el of all) {
    const ln = el.localName || el.nodeName || '';
    const lower = String(ln).toLowerCase();
    if (lower === localName.toLowerCase() || lower.endsWith(`:${localName.toLowerCase()}`)) {
      // endsWith handles prefixed nodeName in some DOMs; localName check below is primary
    }
    if ((el.localName && el.localName.toLowerCase() === localName.toLowerCase()) || (!el.localName && String(el.nodeName).toLowerCase() === localName.toLowerCase())) {
      out.push(el);
    }
  }
  return out;
}

function findFirstByLocalNames(doc, names) {
  const wanted = new Set(names.map((n) => n.toLowerCase()));
  const all = Array.from(doc.getElementsByTagName('*'));
  for (const el of all) {
    const ln = (el.localName || el.nodeName || '').toLowerCase();
    if (wanted.has(ln)) return el;
  }
  return null;
}

function findAllByLocalName(doc, name) {
  const wanted = name.toLowerCase();
  const all = Array.from(doc.getElementsByTagName('*'));
  const out = [];
  for (const el of all) {
    const ln = (el.localName || el.nodeName || '').toLowerCase();
    if (ln === wanted) out.push(el);
  }
  return out;
}

function getAttr(el, name) {
  if (!el) return '';
  if (typeof el.getAttribute === 'function') {
    const direct = el.getAttribute(name);
    if (direct != null) return direct;
    // tentativa case-insensitive
    if (el.attributes) {
      for (const attr of Array.from(el.attributes)) {
        if ((attr.name || '').toLowerCase() === name.toLowerCase()) return attr.value;
      }
    }
  }
  return '';
}

function parseContainer(containerXml) {
  const doc = parseXml(containerXml, 'O container.xml do EPUB');
  const rootfiles = findAllByLocalName(doc, 'rootfile');
  if (!rootfiles.length) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O EPUB não contém uma referência OPF válida.');
  }
  // escolhe o primeiro rootfile com full-path válido (normalmente só existe um)
  for (const rf of rootfiles) {
    const fullPath = getAttr(rf, 'full-path').trim();
    const mediaType = getAttr(rf, 'media-type').trim().toLowerCase();
    if (!fullPath) continue;
    if (mediaType && mediaType !== 'application/oebps-package+xml') continue;
    const normalized = normalizeZipPath(fullPath);
    if (!isSafeRelativePath(normalized)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O EPUB referencia um caminho OPF inseguro.');
    }
    return normalized;
  }
  throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O EPUB não contém uma referência OPF válida.');
}

function extractDcMetadata(opfDoc) {
  const titles = findAllByLocalName(opfDoc, 'title')
    .filter((el) => (el.namespaceURI || '').includes('purl.org/dc') || (el.nodeName || '').toLowerCase().includes('dc:') || (el.localName || '').toLowerCase() === 'title')
    .map((el) => cleanMetadataValue(getTextContent(el)))
    .filter(isAcceptableMetadataValue);

  // fallback: first <dc:title> or <title> in metadata if namespace filtering removed all
  let title = titles[0] || '';
  if (!title) {
    const anyTitle = findAllByLocalName(opfDoc, 'title')
      .map((el) => cleanMetadataValue(getTextContent(el)))
      .find(isAcceptableMetadataValue);
    title = anyTitle || '';
  }

  const creatorEls = findAllByLocalName(opfDoc, 'creator');
  const creators = [];
  const seen = new Set();
  for (const el of creatorEls) {
    const value = cleanMetadataValue(getTextContent(el));
    if (!isAcceptableMetadataValue(value)) continue;
    const key = value.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    creators.push(value);
  }
  const author = creators.join(', ');

  return { title, author };
}

function parseManifest(opfDoc) {
  const items = findAllByLocalName(opfDoc, 'item');
  const byId = new Map();
  const byHref = new Map();
  for (const item of items) {
    const id = getAttr(item, 'id').trim();
    const href = getAttr(item, 'href').trim();
    const mediaType = getAttr(item, 'media-type').trim().toLowerCase();
    const properties = getAttr(item, 'properties').trim().toLowerCase();
    const record = { id, href, mediaType, properties, el: item };
    if (id) byId.set(id, record);
    if (href) byHref.set(href, record);
  }
  return { items: Array.from(byId.values()).length ? Array.from(byId.values()) : Array.from(byHref.values()), byId };
}

function parseCoverIdFromMeta(opfDoc) {
  const metas = findAllByLocalName(opfDoc, 'meta');
  for (const meta of metas) {
    const name = getAttr(meta, 'name').trim().toLowerCase();
    if (name === 'cover') {
      const content = getAttr(meta, 'content').trim();
      if (content) return content;
    }
    // EPUB3 style: <meta name="cover" ...> or sometimes property forms; keep simple and safe.
    const property = getAttr(meta, 'property').trim().toLowerCase();
    if (property === 'cover') {
      // Some EPUB3s use <meta property="cover" refines="#id"> not common; ignore unsafe cases.
      const content = getAttr(meta, 'content').trim() || cleanMetadataValue(getTextContent(meta));
      if (content) return content;
    }
  }
  return '';
}

function detectCoverManifestItem(opfDoc, manifest) {
  // EPUB2: <meta name="cover" content="cover-id" />
  const coverId = parseCoverIdFromMeta(opfDoc);
  if (coverId && manifest.byId.has(coverId)) {
    return manifest.byId.get(coverId);
  }

  // EPUB3: item properties contains cover-image
  for (const item of manifest.byId.values()) {
    const props = (item.properties || '').split(/\s+/).filter(Boolean);
    if (props.includes('cover-image')) return item;
  }

  // Fallback conservador: id/href comum de capa com media-type de imagem
  for (const item of manifest.byId.values()) {
    const id = (item.id || '').toLowerCase();
    const href = (item.href || '').toLowerCase();
    const mediaType = item.mediaType || '';
    if (!mediaType.startsWith('image/')) continue;
    if (id === 'cover' || id === 'cover-image' || id.includes('coverimage')) return item;
    if (/(^|[\/._-])cover([\/._-]|$)/.test(href)) return item;
  }

  return null;
}

function isSupportedImageMime(mime) {
  return typeof mime === 'string' && /^image\/(jpeg|png|gif|webp|svg\+xml|bmp|x-icon|avif)$/.test(mime.trim().toLowerCase());
}

function mimeFromImagePath(path) {
  const lower = path.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.gif')) return 'image/gif';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.svg')) return 'image/svg+xml';
  if (lower.endsWith('.bmp')) return 'image/bmp';
  if (lower.endsWith('.avif')) return 'image/avif';
  return '';
}

function sniffImageMime(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 4) return '';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  if (bytes.length >= 12 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) return 'image/webp';
  // AVIF/HEIF: ISO BMFF box "ftyp" com brand avif/avis/heic.
  if (bytes.length >= 12 && bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    const brand = String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]).toLowerCase();
    if (brand === 'avif' || brand === 'avis') return 'image/avif';
  }
  // SVG: heurística textual simples
  try {
    const head = strFromU8(bytes.slice(0, 256)).trim().toLowerCase();
    if (head.startsWith('<svg') || (head.startsWith('<?xml') && head.includes('<svg'))) return 'image/svg+xml';
  } catch (_e) {
    // ignore decode errors; not SVG
  }
  return '';
}

function validateCoverBytes(bytes, declaredMime, _path) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) return null;
  const sniffed = sniffImageMime(bytes);

  // Capa só é aceite quando os bytes são positivamente identificados como imagem suportada.
  // Isto evita guardar lixo/HTML/scripts quando o MIME declarado é falso (capa é opcional).
  if (!isSupportedImageMime(sniffed)) return null;

  const declared = (declaredMime || '').trim().toLowerCase();
  // Se o MIME declarado existe mas conflita com o conteúdo real, preferimos o sniff.
  if (declared && isSupportedImageMime(declared) && declared !== sniffed) {
    return { mimeType: sniffed };
  }
  return { mimeType: sniffed };
}

function parseOpf(opfXml, opfPath) {
  const doc = parseXml(opfXml, 'O ficheiro OPF do EPUB');
  const root = doc.documentElement;
  const rootName = (root.localName || root.nodeName || '').toLowerCase();
  if (rootName !== 'package') {
    // alguns DOMs prefixados
    if (!rootName.endsWith(':package') && rootName !== 'opf:package') {
      // ainda pode ser package com namespace; verificação mais permissiva
      if ((root.localName || '').toLowerCase() !== 'package') {
        throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro OPF do EPUB é inválido.');
      }
    }
  }

  const manifestEl = findFirstByLocalNames(doc, ['manifest']);
  const metadataEl = findFirstByLocalNames(doc, ['metadata']);
  if (!manifestEl || !metadataEl) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro OPF do EPUB está incompleto.');
  }

  const { title, author } = extractDcMetadata(doc);
  const manifest = parseManifest(doc);
  const coverItem = detectCoverManifestItem(doc, manifest);

  let coverPath = '';
  let coverMimeType = '';
  if (coverItem && coverItem.href) {
    const resolved = resolveRelativePath(opfPath, coverItem.href);
    if (resolved && isSafeRelativePath(resolved)) {
      coverPath = resolved;
      coverMimeType = isSupportedImageMime(coverItem.mediaType) ? coverItem.mediaType.toLowerCase() : (mimeFromImagePath(resolved) || '');
    } else {
      // caminho de capa inseguro/inválido: ignora capa (não invalida EPUB)
      coverPath = '';
      coverMimeType = '';
    }
  }

  return { title, author, coverPath, coverMimeType };
}

function extractTitleFallback(file) {
  const name = getFileName(file).trim();
  if (!name) return 'Sem título';
  const base = hasEpubExtension(name) ? name.replace(/\.epub$/i, '').trim() : name.trim();
  const cleaned = cleanMetadataValue(base);
  return cleaned || 'Sem título';
}

export async function importEpub(file, options = {}) {
  if (!isBlobLike(file)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Ficheiro EPUB inválido.');
  }
  if (typeof file.size !== 'number' || file.size <= 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro EPUB está vazio ou tem tamanho inválido.');
  }

  validateEpubNameOrMime(file);

  const zipBytes = await readZipBytes(file);

  // Validação EPUB estrita do mimetype (primeira entrada, STORE, sem extra, conteúdo exacto).
  // Isto usa a estrutura ZIP original antes de qualquer extracção.
  validateMimetypeEntryStrict(zipBytes);

  // Inspecção do central directory para pré-validar tamanhos declarados e duplicados das
  // entradas que vamos descomprimir (container/opf/capa). Não descomprime payloads.
  const { entries: centralEntries } = listCentralDirectoryEntries(zipBytes);
  validateDeclaredEntrySafety(centralEntries, CONTAINER_PATH, MAX_CONTAINER_XML_BYTES, 'O container.xml do EPUB', { required: true });
  // OPF só é conhecido após ler container.xml; a segurança aplica-se antes de extrair OPF.

  // Rejeita entrada mimetype duplicada (central dir) quando parseável.
  validateDeclaredEntrySafety(centralEntries, MIMETYPE_PATH, 64, 'O mimetype do EPUB', { required: false });
  if (centralEntries) {
    const mimeMatches = centralEntries.filter((e) => e.name === MIMETYPE_PATH);
    if (mimeMatches.length > 1) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O EPUB contém entradas mimetype duplicadas.');
    }
  }

  // 1) Extracção selectiva: apenas mimetype + container.xml
  const bootstrapEntries = unzipSelected(zipBytes, [MIMETYPE_PATH, CONTAINER_PATH], {
    [MIMETYPE_PATH]: { maxBytes: 64 },
    [CONTAINER_PATH]: { maxBytes: MAX_CONTAINER_XML_BYTES }
  });

  const mimetypeBytes = getEntry(bootstrapEntries, MIMETYPE_PATH);
  if (!mimetypeBytes) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O EPUB não contém o ficheiro mimetype obrigatório.');
  }
  const mimetypeContent = decodeUtf8(mimetypeBytes, 'o mimetype do EPUB');
  if (mimetypeContent !== EPUB_MIME_TYPE) {
    // defesa adicional (o strict já validou bytes exactos)
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O conteúdo do mimetype EPUB é inválido.');
  }

  const containerBytes = enforceDecompressedLimit(getEntry(bootstrapEntries, CONTAINER_PATH), MAX_CONTAINER_XML_BYTES, 'O container.xml do EPUB');
  if (!containerBytes) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O EPUB não contém META-INF/container.xml.');
  }
  const containerXml = decodeUtf8(containerBytes, 'o container.xml do EPUB');
  const opfPath = parseContainer(containerXml);

  // Pré-validação do OPF declarado no central directory (se disponível)
  validateDeclaredEntrySafety(centralEntries, opfPath, MAX_OPF_BYTES, 'O ficheiro OPF do EPUB', { required: true });

  // 2) Extracção selectiva: apenas OPF
  const opfEntries = unzipSelected(zipBytes, [opfPath], {
    [opfPath]: { maxBytes: MAX_OPF_BYTES }
  });
  const opfBytes = enforceDecompressedLimit(getEntry(opfEntries, opfPath), MAX_OPF_BYTES, 'O ficheiro OPF do EPUB');
  if (!opfBytes) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro OPF referenciado pelo EPUB não existe.');
  }
  const opfXml = decodeUtf8(opfBytes, 'o ficheiro OPF do EPUB');
  const parsed = parseOpf(opfXml, opfPath);

  let title = isAcceptableMetadataValue(parsed.title) ? parsed.title : '';
  let author = isAcceptableMetadataValue(parsed.author) ? parsed.author : '';
  if (!title) title = extractTitleFallback(file);
  if (!author) author = '';

  // 3) Extracção selectiva opcional: apenas capa identificada
  let cover = null;
  let coverMimeType = null;
  if (parsed.coverPath) {
    try {
      validateDeclaredEntrySafety(centralEntries, parsed.coverPath, MAX_COVER_BYTES, 'A capa do EPUB');
      const coverEntries = unzipSelected(zipBytes, [parsed.coverPath], {
        [parsed.coverPath]: { maxBytes: MAX_COVER_BYTES }
      });
      const coverBytes = enforceDecompressedLimit(getEntry(coverEntries, parsed.coverPath), MAX_COVER_BYTES, 'A capa do EPUB');
      if (coverBytes) {
        const validated = validateCoverBytes(coverBytes, parsed.coverMimeType, parsed.coverPath);
        if (validated) {
          cover = new Blob([coverBytes], { type: validated.mimeType });
          coverMimeType = validated.mimeType;
        }
      }
      // capa declarada mas inexistente/inválida => importa sem capa
    } catch (error) {
      // Falha de segurança/tamanho da capa: não invalida o EPUB; apenas ignora a capa.
      // Erros de parsing/estrutura do ZIP já teriam falhado antes.
      cover = null;
      coverMimeType = null;
    }
  }

  const addOptions = options && typeof options === 'object' ? options : {};

  return addBook({
    title,
    author,
    format: EPUB_FORMAT,
    mimeType: EPUB_MIME_TYPE,
    file,
    ...(cover ? { cover, coverMimeType } : {})
  }, addOptions);
}

export default importEpub;




