import { addBook, LibraryError, LIBRARY_ERROR_CODES } from '../repository.js';

const PDF_FORMAT = 'pdf';
const PDF_MIME_TYPE = 'application/pdf';
const PDF_SIGNATURE = '%PDF-';
const SIGNATURE_SCAN_BYTES = 1024;
const METADATA_SCAN_BYTES = 256 * 1024; // lê apenas janelas limitadas (início/fim), nunca o PDF inteiro
const METADATA_TAIL_BYTES = 128 * 1024;
const MAX_METADATA_LENGTH = 500;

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

function hasPdfExtension(name) {
  return /\.pdf$/i.test(name.trim());
}

function isPdfMimeType(mime) {
  return mime === 'application/pdf';
}

function isGenericMimeType(mime) {
  return !mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream';
}

function bytesToLatin1(bytes) {
  // Preserva mapeamento 1:1 byte->codepoint para inspeção de tokens PDF.
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    out += String.fromCharCode(...slice);
  }
  return out;
}

async function readBlobBytes(blob, start, end) {
  const slice = blob.slice(start, end);
  try {
    const buffer = await slice.arrayBuffer();
    return new Uint8Array(buffer);
  } catch (error) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível ler o ficheiro PDF.', { cause: error });
  }
}

async function readSignaturePrefix(file) {
  const length = Math.min(file.size, SIGNATURE_SCAN_BYTES);
  return readBlobBytes(file, 0, length);
}

function hasPdfSignature(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < PDF_SIGNATURE.length) return false;
  for (let i = 0; i < PDF_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PDF_SIGNATURE.charCodeAt(i)) return false;
  }
  return true;
}

function validatePdfNameOrMime(file) {
  const name = getFileName(file);
  const mime = getMimeType(file);

  if (name && !hasPdfExtension(name)) {
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
    const knownNonPdfExt = ['.txt', '.epub', '.png', '.jpg', '.jpeg', '.gif', '.zip', '.docx', '.mp3', '.mp4', '.bin', '.exe'];
    // Conflito claro: extensão de outro formato conhecido + MIME explicitamente não-PDF/não-genérico.
    if (ext && knownNonPdfExt.includes(ext) && !isPdfMimeType(mime) && !isGenericMimeType(mime)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um PDF válido.');
    }
    // Extensão não-pdf com MIME explicitamente não-PDF e não-genérico => rejeitar.
    if (ext && ext !== '.pdf' && !isGenericMimeType(mime) && !isPdfMimeType(mime)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um PDF válido.');
    }
    // Extensão não-pdf com MIME genérico/vazio: deixa a assinatura decidir.
  }

  if (mime && !isGenericMimeType(mime) && !isPdfMimeType(mime)) {
    if (hasPdfExtension(name)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não corresponde a um PDF válido.');
    }
    // Sem extensão .pdf e MIME explicitamente incompatível: rejeitar.
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um PDF válido.');
  }

  const acceptable = hasPdfExtension(name) || isPdfMimeType(mime) || isGenericMimeType(mime) || (!name && !mime);
  if (!acceptable) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um PDF válido.');
  }
}

function isWhitespaceChar(ch) {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t' || ch === '\f' || ch === '\0';
}

function isDelimiterChar(ch) {
  return ch === '(' || ch === ')' || ch === '<' || ch === '>' || ch === '[' || ch === ']' || ch === '{' || ch === '}' || ch === '/' || ch === '%';
}

function skipWhitespaceAndComments(source, index) {
  let i = index;
  while (i < source.length) {
    const ch = source[i];
    if (isWhitespaceChar(ch)) {
      i += 1;
      continue;
    }
    if (ch === '%') {
      // comentário PDF até fim de linha
      while (i < source.length && source[i] !== '\n' && source[i] !== '\r') i += 1;
      continue;
    }
    break;
  }
  return i;
}

function rawStringToBytes(raw) {
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i) & 0xff;
  }
  return bytes;
}

function decodePdfLiteralString(source, startIndex) {
  // startIndex aponta para '('
  let i = startIndex + 1;
  let depth = 1;
  let out = '';

  while (i < source.length && depth > 0) {
    const ch = source[i];

    if (ch === '\\') {
      const next = source[i + 1];
      if (next === undefined) break;
      if (next === 'n') { out += '\n'; i += 2; continue; }
      if (next === 'r') { out += '\r'; i += 2; continue; }
      if (next === 't') { out += '\t'; i += 2; continue; }
      if (next === 'b') { out += '\b'; i += 2; continue; }
      if (next === 'f') { out += '\f'; i += 2; continue; }
      if (next === '(') { out += '('; i += 2; continue; }
      if (next === ')') { out += ')'; i += 2; continue; }
      if (next === '\\') { out += '\\'; i += 2; continue; }
      if (next === '\n') { i += 2; continue; } // line continuation
      if (next === '\r') { i += (source[i + 2] === '\n') ? 3 : 2; continue; }

      // Octal \ddd (1-3 dígitos)
      if (next >= '0' && next <= '7') {
        let oct = next;
        let j = i + 2;
        while (j < source.length && j < i + 4 && source[j] >= '0' && source[j] <= '7') {
          oct += source[j];
          j += 1;
        }
        const code = parseInt(oct, 8);
        if (Number.isFinite(code)) out += String.fromCharCode(code & 0xff);
        i = j;
        continue;
      }

      // Escape desconhecido: ignora a barra, mantém o caractere seguinte.
      out += next;
      i += 2;
      continue;
    }

    if (ch === '(') {
      depth += 1;
      out += ch;
      i += 1;
      continue;
    }
    if (ch === ')') {
      depth -= 1;
      if (depth === 0) {
        const bytes = rawStringToBytes(out);
        return { value: decodeBytesAsText(bytes), end: i + 1 };
      }
      out += ch;
      i += 1;
      continue;
    }

    out += ch;
    i += 1;
  }

  return null; // malformado
}

function hexPairToByte(pair) {
  const value = parseInt(pair, 16);
  return Number.isFinite(value) ? value : null;
}

function decodeBytesAsText(bytes) {
  if (!bytes.length) return '';
  // UTF-16BE BOM
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    try {
      return new TextDecoder('utf-16be', { fatal: false }).decode(bytes);
    } catch {
      // fallback manual
      let out = '';
      for (let i = 2; i + 1 < bytes.length; i += 2) {
        out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
      }
      return out;
    }
  }
  // UTF-8 BOM
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    try {
      return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    } catch {
      return bytesToLatin1(bytes.slice(3));
    }
  }
  // Tenta UTF-8; se falhar, tenta latin1/windows-1252.
  try {
    const utf8 = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return utf8;
  } catch {
    try {
      return new TextDecoder('windows-1252', { fatal: false }).decode(bytes);
    } catch {
      return bytesToLatin1(bytes);
    }
  }
}

function decodePdfHexString(source, startIndex) {
  // startIndex aponta para '<' (mas não '<<')
  let i = startIndex + 1;
  let hex = '';
  while (i < source.length) {
    const ch = source[i];
    if (ch === '>') {
      const clean = hex.replace(/\s+/g, '');
      if (clean.length === 0) return { value: '', end: i + 1 };
      if (!/^[0-9a-fA-F]+$/.test(clean)) return null;
      const padded = clean.length % 2 === 0 ? clean : `${clean}0`;
      const bytes = [];
      for (let p = 0; p < padded.length; p += 2) {
        const b = hexPairToByte(padded.slice(p, p + 2));
        if (b === null) return null;
        bytes.push(b);
      }
      return { value: decodeBytesAsText(new Uint8Array(bytes)), end: i + 1 };
    }
    hex += ch;
    i += 1;
    if (hex.length > MAX_METADATA_LENGTH * 8) return null; // proteção
  }
  return null;
}

function extractPdfStringValue(source, keyIndex, keyLength) {
  let i = skipWhitespaceAndComments(source, keyIndex + keyLength);
  if (i >= source.length) return null;

  const ch = source[i];
  if (ch === '(') {
    return decodePdfLiteralString(source, i);
  }
  if (ch === '<') {
    // distinguir '<' (hex string) de '<<' (dict)
    if (source[i + 1] === '<') return null;
    return decodePdfHexString(source, i);
  }
  return null;
}

function cleanMetadataValue(value) {
  if (typeof value !== 'string') return '';
  // Remove BOM e nulls, normaliza whitespace de controlo.
  let cleaned = value.replace(/^\uFEFF/, '').replace(/\u0000/g, '');
  // Troca control chars (except \n\r\t) por espaço.
  cleaned = cleaned.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
  // Normaliza espaços/tabs mas preserva quebras de linha decodificadas.
  cleaned = cleaned.replace(/[ \t\f]+/g, ' ');
  cleaned = cleaned.replace(/ *\n */g, '\n');
  cleaned = cleaned.replace(/ *\r */g, '\r');
  cleaned = cleaned.trim();
  return cleaned;
}

function isAcceptableMetadataValue(value) {
  if (!value) return false;
  if (value.length > MAX_METADATA_LENGTH) return false;
  // Rejeita valores que são só pontuação/ruído
  if (!/[A-Za-zÀ-ÖØ-öø-ÿ0-9]/.test(value)) return false;
  // Rejeita excesso de caracteres de substituição
  const replacements = (value.match(/\uFFFD/g) || []).length;
  if (replacements > 0 && replacements / value.length > 0.1) return false;
  return true;
}

function findMetadataField(source, fieldName) {
  // Procura /Title ou /Author como nome PDF (seguido de delimitador/whitespace).
  const needle = `/${fieldName}`;
  let from = 0;
  while (from < source.length) {
    const idx = source.indexOf(needle, from);
    if (idx === -1) return '';
    const after = source[idx + needle.length];
    if (after === undefined || isWhitespaceChar(after) || isDelimiterChar(after)) {
      // Confirma que não é prefixo de outro nome (ex: /TitleX)
      const prev = idx > 0 ? source[idx - 1] : '';
      const prevOk = idx === 0 || isWhitespaceChar(prev) || isDelimiterChar(prev);
      if (prevOk) {
        const extracted = extractPdfStringValue(source, idx, needle.length);
        if (extracted && typeof extracted.value === 'string') {
          const cleaned = cleanMetadataValue(extracted.value);
          if (isAcceptableMetadataValue(cleaned)) return cleaned;
        }
      }
    }
    from = idx + needle.length;
  }
  return '';
}

async function readMetadataSource(file) {
  const size = file.size;
  const parts = [];

  const headEnd = Math.min(size, METADATA_SCAN_BYTES);
  const head = await readBlobBytes(file, 0, headEnd);
  parts.push(bytesToLatin1(head));

  if (size > METADATA_SCAN_BYTES) {
    const tailStart = Math.max(headEnd, size - METADATA_TAIL_BYTES);
    const tail = await readBlobBytes(file, tailStart, size);
    if (tailStart > headEnd) {
      parts.push('\n');
    }
    parts.push(bytesToLatin1(tail));
  }

  return parts.join('');
}

function extractTitleFallback(file) {
  const name = getFileName(file).trim();
  if (!name) return 'Sem título';
  const base = hasPdfExtension(name) ? name.replace(/\.pdf$/i, '').trim() : name.trim();
  const cleaned = cleanMetadataValue(base);
  return cleaned || 'Sem título';
}

export async function importPdf(file, options = {}) {
  if (!isBlobLike(file)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Ficheiro PDF inválido.');
  }
  if (typeof file.size !== 'number' || file.size <= 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro PDF está vazio ou tem tamanho inválido.');
  }

  validatePdfNameOrMime(file);

  // Validação de assinatura por leitura limitada (prefixo), sem carregar o PDF inteiro.
  const signatureBytes = await readSignaturePrefix(file);
  if (!hasPdfSignature(signatureBytes)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não contém uma assinatura PDF válida.');
  }

  // Metadados best-effort: lê apenas janelas limitadas (início e opcionalmente fim).
  let title = '';
  let author = '';
  try {
    const source = await readMetadataSource(file);
    title = findMetadataField(source, 'Title');
    author = findMetadataField(source, 'Author');
  } catch {
    // best-effort: falha de extracção não deve invalidar um PDF válido
    title = '';
    author = '';
  }

  if (!title) {
    title = extractTitleFallback(file);
  }
  if (!author) {
    author = '';
  }

  const addOptions = options && typeof options === 'object' ? options : {};

  return addBook({
    title,
    author,
    format: PDF_FORMAT,
    mimeType: PDF_MIME_TYPE,
    file
  }, addOptions);
}

export default importPdf;
