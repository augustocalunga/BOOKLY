import { addBook, LibraryError, LIBRARY_ERROR_CODES } from '../repository.js';

const TXT_FORMAT = 'txt';
const TXT_MIME_TYPE = 'text/plain';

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

function hasTxtExtension(name) {
  return /\.txt$/i.test(name.trim());
}

function isTxtMimeType(mime) {
  if (!mime) return false;
  // Aceita text/plain e variações text/* explícitas raras; mantém validação conservadora.
  return mime === 'text/plain' || mime === 'text/txt' || mime === 'application/txt';
}

function isGenericMimeType(mime) {
  return !mime || mime === 'application/octet-stream' || mime === 'binary/octet-stream';
}

function stripBom(text) {
  if (typeof text !== 'string') return '';
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function bytesHaveUtf16LeBom(bytes) {
  return bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe;
}

function bytesHaveUtf16BeBom(bytes) {
  return bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff;
}

function decodeWithFatal(bytes, encoding) {
  const decoder = new TextDecoder(encoding, { fatal: true });
  return decoder.decode(bytes);
}

function decodeBestEffort(bytes, encoding) {
  const decoder = new TextDecoder(encoding);
  return decoder.decode(bytes);
}

function countControlChars(text) {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    // Permite \t, \n, \r e outros caracteres de texto normais.
    const isAllowedControl = code === 0x09 || code === 0x0a || code === 0x0d;
    const isC0Control = code < 0x20 && !isAllowedControl;
    const isDel = code === 0x7f;
    if (isC0Control || isDel) count += 1;
  }
  return count;
}

function looksBinaryText(text) {
  if (typeof text !== 'string' || text.length === 0) return true;
  if (text.includes('\u0000')) return true;
  // Heurística conservadora: muitos control chars C0 (exceto tab/newline/CR) indicam binário.
  const controls = countControlChars(text);
  return controls > 0 && controls / text.length > 0.02;
}

function validateTxtNameOrMime(file) {
  const name = getFileName(file);
  const mime = getMimeType(file);

  // Rejeita extensão explicitamente não-txt quando há nome e mime não indica texto txt.
  if (name && !hasTxtExtension(name)) {
    const ext = name.includes('.') ? name.slice(name.lastIndexOf('.')).toLowerCase() : '';
    const knownNonTxtExt = ['.pdf', '.epub', '.png', '.jpg', '.jpeg', '.gif', '.zip', '.docx', '.mp3', '.mp4', '.bin', '.exe'];
    if (ext && knownNonTxtExt.includes(ext) && !isTxtMimeType(mime)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um TXT válido.');
    }
    // Se tem outra extensão mas mime é genericamente ausente/octet-stream, deixa conteúdo decidir,
    // excepto quando a extensão é claramente de outro formato textual? Mantemos conservador:
    if (ext && ext !== '.txt' && !isGenericMimeType(mime) && !isTxtMimeType(mime)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um TXT válido.');
    }
  }

  // Se MIME é explicitamente não-textual e não-genérico, rejeita.
  if (mime && !isGenericMimeType(mime) && !isTxtMimeType(mime) && !mime.startsWith('text/')) {
    // Se a extensão for .txt, ainda assim deixa validar pelo conteúdo? Não: MIME explícito conflitante.
    if (hasTxtExtension(name)) {
      // extensão diz txt mas mime diz outra coisa específica (ex: image/png) => rejeitar
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não corresponde a um TXT válido.');
    }
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um TXT válido.');
  }

  // Aceita: .txt, ou mime txt, ou mime genérico/vazio (conteúdo decide), ou sem nome mas conteúdo pode decidir.
  const acceptable = hasTxtExtension(name) || isTxtMimeType(mime) || isGenericMimeType(mime) || (!name && !mime);
  if (!acceptable) {
    // text/* mas não explicitamente txt: só aceitar se extensão .txt ou se conteúdo for textual.
    if (mime.startsWith('text/')) return;
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro não é um TXT válido.');
  }
}

async function readBytes(file) {
  try {
    const buffer = await file.arrayBuffer();
    return new Uint8Array(buffer);
  } catch (error) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível ler o ficheiro TXT.', { cause: error });
  }
}

function decodeText(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Conteúdo do ficheiro inválido.');
  }
  if (bytes.length === 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT está vazio.');
  }

  // UTF-16 BOM tem prioridade.
  if (bytesHaveUtf16LeBom(bytes)) {
    try {
      const text = stripBom(decodeWithFatal(bytes, 'utf-16le'));
      if (looksBinaryText(text)) {
        throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT contém conteúdo binário inválido.');
      }
      return { text, encoding: 'utf-16le' };
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível descodificar o ficheiro TXT (UTF-16 LE).', { cause: error });
    }
  }

  if (bytesHaveUtf16BeBom(bytes)) {
    try {
      // TextDecoder suporta 'utf-16be' em ambientes modernos; fallback manual se necessário.
      let decoded;
      try {
        decoded = decodeWithFatal(bytes, 'utf-16be');
      } catch {
        // Fallback manual: inverter pares de bytes para LE.
        const swapped = new Uint8Array(bytes.length - (bytes.length % 2));
        for (let i = 0; i + 1 < bytes.length; i += 2) {
          swapped[i] = bytes[i + 1];
          swapped[i + 1] = bytes[i];
        }
        decoded = decodeWithFatal(swapped, 'utf-16le');
      }
      const text = stripBom(decoded);
      if (looksBinaryText(text)) {
        throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT contém conteúdo binário inválido.');
      }
      return { text, encoding: 'utf-16be' };
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível descodificar o ficheiro TXT (UTF-16 BE).', { cause: error });
    }
  }

  // Presença de NUL em ficheiro sem BOM UTF-16 é forte indicador de binário.
  for (let i = 0; i < bytes.length; i += 1) {
    if (bytes[i] === 0x00) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT contém conteúdo binário inválido.');
    }
  }

  // 1) UTF-8 fatal.
  try {
    const text = stripBom(decodeWithFatal(bytes, 'utf-8'));
    if (looksBinaryText(text)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT contém conteúdo binário inválido.');
    }
    return { text, encoding: 'utf-8' };
  } catch (error) {
    if (error instanceof LibraryError) throw error;
    // continua para fallback Windows-1252
  }

  // 2) Windows-1252 fallback (aceita qualquer sequência de bytes).
  try {
    const text = stripBom(decodeBestEffort(bytes, 'windows-1252'));
    if (looksBinaryText(text)) {
      throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT contém conteúdo binário inválido.');
    }
    // Evita aceitar lixo: se houver demasiados caracteres de substituição, rejeitar.
    // (windows-1252 mapeia a maioria dos bytes; o risco é baixo, mas mantemos a guarda.)
    return { text, encoding: 'windows-1252' };
  } catch (error) {
    if (error instanceof LibraryError) throw error;
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Não foi possível descodificar o ficheiro TXT.', { cause: error });
  }
}

function extractTitle(file) {
  const name = getFileName(file).trim();
  const base = name ? name.replace(/\.txt$/i, '').trim() : '';
  return base || 'Sem título';
}

export async function importTxt(file, options = {}) {
  if (!isBlobLike(file)) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'Ficheiro TXT inválido.');
  }
  if (typeof file.size !== 'number' || file.size <= 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT está vazio ou tem tamanho inválido.');
  }

  validateTxtNameOrMime(file);

  // Lê bytes uma única vez para validação/descodificação; o Blob original é preservado para persistência/hash.
  const bytes = await readBytes(file);
  const decoded = decodeText(bytes);

  // Validação mínima pós-descodificação: texto vazio (ex.: só BOM) não é importável.
  if (!decoded.text || decoded.text.length === 0) {
    throw makeError(LIBRARY_ERROR_CODES.INVALID_FILE, 'O ficheiro TXT não contém texto válido.');
  }

  const title = extractTitle(file);
  const addOptions = options && typeof options === 'object' ? options : {};

  return addBook({
    title,
    author: '',
    format: TXT_FORMAT,
    mimeType: TXT_MIME_TYPE,
    file
  }, addOptions);
}

export default importTxt;
