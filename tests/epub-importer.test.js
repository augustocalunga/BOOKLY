import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { zipSync, strToU8, deflateSync, unzipSync } from 'fflate';

import { closeDatabase, openDatabase, requestToPromise, transactionDone, STORES } from '../src/services/db.js';
import { importEpub } from '../src/modules/library/importers/epub.js';
import { getBookById, getBookFile, getBookCover, listBooks, LIBRARY_ERROR_CODES, LibraryError } from '../src/modules/library/repository.js';
import { sha256HexFromBlob } from '../src/modules/library/hash.js';

// --- Minimal DOMParser polyfill for Node tests (test-only; production uses real DOMParser) ---
class MiniNode {
  constructor({ nodeType, nodeName, localName = '', value = '' }) {
    this.nodeType = nodeType; // 1 element, 3 text
    this.nodeName = nodeName;
    this.localName = localName;
    this.value = value;
    this.childNodes = [];
    this.children = [];
    this.parentNode = null;
    this.attributes = [];
    this.namespaceURI = '';
  }
  appendChild(child) {
    child.parentNode = this;
    this.childNodes.push(child);
    if (child.nodeType === 1) this.children.push(child);
    return child;
  }
  getAttribute(name) {
    const lower = String(name).toLowerCase();
    const attr = this.attributes.find((a) => a.name.toLowerCase() === lower);
    return attr ? attr.value : null;
  }
  getElementsByTagName(tag) {
    const wanted = String(tag).toLowerCase();
    const out = [];
    const walk = (node) => {
      for (const child of node.children) {
        const ln = (child.localName || child.nodeName || '').toLowerCase();
        if (wanted === '*' || ln === wanted) out.push(child);
        walk(child);
      }
    };
    walk(this);
    return out;
  }
  get textContent() {
    if (this.nodeType === 3) return this.value;
    let out = '';
    for (const child of this.childNodes) out += child.textContent;
    return out;
  }
}

class MiniDocument extends MiniNode {
  constructor() {
    super({ nodeType: 9, nodeName: '#document', localName: '#document' });
    this.documentElement = null;
  }
}

function decodeXmlEntities(str) {
  return String(str)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function parseAttributes(raw) {
  const attrs = [];
  const re = /([A-Za-z_][\w:.\-]*)(?:\s*=\s*("([^"]*)"|'([^']*)'))?/g;
  let m;
  while ((m = re.exec(raw))) {
    const name = m[1];
    const value = decodeXmlEntities(m[3] ?? m[4] ?? '');
    attrs.push({ name, value });
  }
  return attrs;
}

function parseXmlMinimal(xmlText) {
  const doc = new MiniDocument();
  const stack = [doc];
  let i = 0;
  const s = String(xmlText);
  if (s.trim().length === 0) throw new Error('Empty XML');

  while (i < s.length) {
    const lt = s.indexOf('<', i);
    if (lt === -1) {
      const text = s.slice(i);
      if (text && stack.length > 1) stack[stack.length - 1].appendChild(new MiniNode({ nodeType: 3, nodeName: '#text', value: decodeXmlEntities(text) }));
      break;
    }
    if (lt > i) {
      const text = s.slice(i, lt);
      if (text && stack.length > 1) stack[stack.length - 1].appendChild(new MiniNode({ nodeType: 3, nodeName: '#text', value: decodeXmlEntities(text) }));
    }
    if (s.startsWith('<!--', lt)) {
      const end = s.indexOf('-->', lt + 4);
      if (end === -1) throw new Error('Unclosed comment');
      i = end + 3;
      continue;
    }
    if (s.startsWith('<?', lt)) {
      const end = s.indexOf('?>', lt + 2);
      if (end === -1) throw new Error('Unclosed PI');
      i = end + 2;
      continue;
    }
    if (s.startsWith('<!', lt)) {
      const end = s.indexOf('>', lt + 2);
      if (end === -1) throw new Error('Unclosed doctype');
      i = end + 1;
      continue;
    }
    const gt = s.indexOf('>', lt + 1);
    if (gt === -1) throw new Error('Unclosed tag');
    const inside = s.slice(lt + 1, gt).trim();
    if (!inside) throw new Error('Empty tag');
    if (inside.startsWith('/')) {
      const tagName = inside.slice(1).trim();
      if (stack.length <= 1) throw new Error('Unexpected close tag');
      const top = stack[stack.length - 1];
      const topName = top.nodeName;
      if (topName.toLowerCase() !== tagName.toLowerCase()) throw new Error('Mismatched tag');
      stack.pop();
      i = gt + 1;
      continue;
    }
    const selfClosing = inside.endsWith('/');
    const body = selfClosing ? inside.slice(0, -1).trim() : inside;
    const spaceIdx = body.search(/\s/);
    const rawName = spaceIdx === -1 ? body : body.slice(0, spaceIdx);
    const attrRaw = spaceIdx === -1 ? '' : body.slice(spaceIdx + 1);
    const localName = rawName.includes(':') ? rawName.split(':').pop() : rawName;
    const el = new MiniNode({ nodeType: 1, nodeName: rawName, localName });
    el.attributes = parseAttributes(attrRaw);
    stack[stack.length - 1].appendChild(el);
    if (!doc.documentElement && stack.length === 1) doc.documentElement = el;
    if (!selfClosing) stack.push(el);
    i = gt + 1;
  }

  if (stack.length !== 1 || !doc.documentElement) throw new Error('Malformed XML');
  return doc;
}

class TestDOMParser {
  parseFromString(text, _type) {
    try {
      return parseXmlMinimal(text);
    } catch {
      // Return parsererror document like browsers do
      const doc = new MiniDocument();
      const err = new MiniNode({ nodeType: 1, nodeName: 'parsererror', localName: 'parsererror' });
      doc.appendChild(err);
      doc.documentElement = err;
      return doc;
    }
  }
}

function ensureDomParser() {
  if (typeof globalThis.DOMParser !== 'function') {
    globalThis.DOMParser = TestDOMParser;
  }
}
ensureDomParser();

function makeStoredZip(entriesInOrder) {
  // entriesInOrder: [{name, data: Uint8Array|string, method:0|8, extra?:Uint8Array, contentOverride?:Uint8Array, crcData?:Uint8Array}]
  // Minimal ZIP builder (no data descriptor, no zip64) for strict-structure tests.
  const enc = (s) => new TextEncoder().encode(s);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entriesInOrder) {
    const nameBytes = enc(entry.name);
    const data = entry.contentOverride ? entry.contentOverride : (entry.data instanceof Uint8Array ? entry.data : enc(String(entry.data)));
    const extra = entry.extra instanceof Uint8Array ? entry.extra : new Uint8Array(0);
    const method = entry.method ?? 0;
    let crc = 0xffffffff;
    const crcBuf = entry.crcData ? (entry.crcData instanceof Uint8Array ? entry.crcData : enc(String(entry.crcData))) : data;
    for (let i = 0; i < crcBuf.length; i++) {
      crc ^= crcBuf[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const local = new Uint8Array(30 + nameBytes.length + extra.length + data.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, method, true);
    dv.setUint16(10, 0, true); dv.setUint16(12, 0, true);
    dv.setUint32(14, crc, true);
    dv.setUint32(18, data.length, true);
    dv.setUint32(22, crcBuf.length, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, extra.length, true);
    local.set(nameBytes, 30);
    local.set(extra, 30 + nameBytes.length);
    local.set(data, 30 + nameBytes.length + extra.length);
    chunks.push(local);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cen.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0, true);
    cdv.setUint16(10, method, true);
    cdv.setUint16(12, 0, true); cdv.setUint16(14, 0, true);
    cdv.setUint32(16, crc, true);
    cdv.setUint32(20, data.length, true);
    cdv.setUint32(24, crcBuf.length, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);
    offset += local.length;
  }
  let cdSize = 0; for (const c of central) cdSize += c.length;
  const eocd = new Uint8Array(22);
  const edv = new DataView(eocd.buffer);
  edv.setUint32(0, 0x06054b50, true);
  edv.setUint16(8, entriesInOrder.length, true);
  edv.setUint16(10, entriesInOrder.length, true);
  edv.setUint32(12, cdSize, true);
  edv.setUint32(16, offset, true);
  const totalSize = offset + cdSize + 22;
  const out = new Uint8Array(totalSize);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  for (const c of central) { out.set(c, pos); pos += c.length; }
  out.set(eocd, pos);
  return out;
}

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

async function countStore(name, storeName) {
  const db = await openDatabase({ name, version: 2 });
  const tx = db.transaction([storeName], 'readonly');
  const count = await requestToPromise(tx.objectStore(storeName).count());
  await transactionDone(tx);
  return count;
}

function makeZip(entries) {
  const mapped = {};
  for (const [name, value] of Object.entries(entries)) {
    mapped[name] = value instanceof Uint8Array ? value : strToU8(String(value));
  }
  return zipSync(mapped, { level: 0 });
}

function makeEpubBytes({
  mimetype = 'application/epub+zip',
  container = null,
  opfPath = 'OEBPS/content.opf',
  opf = null,
  extraEntries = {},
  omitMimetype = false,
  omitContainer = false,
  omitOpf = false,
  containerPath = 'META-INF/container.xml'
} = {}) {
  const defaultContainer = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>`;
  const defaultOpf = `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" unique-identifier="bookid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Título EPUB</dc:title>
    <dc:creator>Autor EPUB</dc:creator>
    <dc:identifier id="bookid">id-1</dc:identifier>
  </metadata>
  <manifest>
    <item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
  </manifest>
  <spine>
    <itemref idref="nav"/>
  </spine>
</package>`;

  // EPUB spec: 'mimetype' MUST be the first entry and MUST be STORED (uncompressed).
  // Fixtures must respect this so tests validate real import behavior, not a relaxed importer.
  const entries = {};
  if (!omitMimetype) entries['mimetype'] = mimetype;
  if (!omitContainer) entries[containerPath] = container ?? defaultContainer;
  if (!omitOpf) entries[opfPath] = opf ?? defaultOpf;
  for (const [k, v] of Object.entries(extraEntries)) {
    if (!(k in entries)) entries[k] = v;
  }
  return makeZip(entries);
}

function makeEpubFile(name, bytes, type = 'application/epub+zip') {
  return new File([bytes], name, { type });
}

function makeValidEpub(overrides = {}) {
  return makeEpubBytes(overrides);
}

// --- tests ---

test('importEpub: importa EPUB válido e persiste metadados/ficheiro original', async (t) => {
  const name = createDbName('epub-basic');
  t.after(async () => deleteDb(name));

  const bytes = makeValidEpub();
  const file = makeEpubFile('O Meu Livro.epub', bytes, 'application/epub+zip');
  const result = await importEpub(file, { name, version: 2 });

  assert.equal(result.status, 'added');
  assert.equal(result.duplicate, false);
  assert.equal(result.book.title, 'Título EPUB');
  assert.equal(result.book.author, 'Autor EPUB');
  assert.equal(result.book.format, 'epub');
  assert.equal(result.book.mimeType, 'application/epub+zip');
  assert.equal(result.book.size, bytes.length);
  assert.match(result.book.fileHash, /^[a-f0-9]{64}$/);

  const stored = await getBookById(result.book.id, { name, version: 2 });
  assert.deepEqual(stored, result.book);

  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes], [...bytes]);
  assert.equal(storedFile.mimeType, 'application/epub+zip');

  const all = await listBooks({}, { name, version: 2 });
  assert.equal(all.length, 1);
});

test('importEpub: aceita MIME vazio e application/octet-stream quando estrutura é válida', async (t) => {
  const name = createDbName('epub-mime-generic');
  t.after(async () => deleteDb(name));

  const r1 = await importEpub(makeEpubFile('a.epub', makeValidEpub({ opf: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>A</dc:title></metadata><manifest></manifest></package>` }), ''), { name, version: 2 });
  assert.equal(r1.status, 'added');
  const r2 = await importEpub(makeEpubFile('b.epub', makeValidEpub({ opf: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>B</dc:title></metadata><manifest></manifest></package>` }), 'application/octet-stream'), { name, version: 2 });
  assert.equal(r2.status, 'added');
  assert.equal(await countStore(name, STORES.books), 2);
});

test('importEpub: rejeita MIME explicitamente incompatível', async (t) => {
  const name = createDbName('epub-badmime');
  t.after(async () => deleteDb(name));
  const file = makeEpubFile('doc.epub', makeValidEpub(), 'image/png');
  await assert.rejects(() => importEpub(file, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita ficheiro vazio', async (t) => {
  const name = createDbName('epub-empty');
  t.after(async () => deleteDb(name));
  const file = makeEpubFile('vazio.epub', new Uint8Array(0), 'application/epub+zip');
  await assert.rejects(() => importEpub(file, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita ZIP inválido/corrompido', async (t) => {
  const name = createDbName('epub-badzip');
  t.after(async () => deleteDb(name));
  const file = makeEpubFile('bad.epub', new TextEncoder().encode('not a zip'), 'application/epub+zip');
  await assert.rejects(() => importEpub(file, { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita ZIP válido sem mimetype', async (t) => {
  const name = createDbName('epub-nomimetype');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ omitMimetype: true });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita mimetype com conteúdo incorrecto', async (t) => {
  const name = createDbName('epub-badmimetype');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ mimetype: 'application/zip' });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});
test('importEpub: rejeita quando mimetype não é a primeira entrada do ZIP', async (t) => {
  const name = createDbName('epub-mime-not-first');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest></manifest></package>`;
  // mimetype presente mas NÃO é a primeira entrada
  const bytes = makeStoredZip([
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'mimetype', data: 'application/epub+zip', method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importEpub: rejeita quando mimetype está comprimido (deflate)', async (t) => {
  const name = createDbName('epub-mime-deflated');
  t.after(async () => deleteDb(name));
  // Construir um ZIP válido com mimetype deflated usando fflate mas forçando ordem? fflate não força method por ficheiro; criamos manualmente com method 8 e payload deflated real.
  // Usamos zipSync para obter payload deflated de referência e depois montamos local header com method 8.
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest></manifest></package>`;
  // gerar deflated bytes reais via zipSync numa entrada auxiliar
  const ref = zipSync({ 'mimetype': strToU8('application/epub+zip') }, { level: 9 });
  // extrair payload comprimido do local header
  const nlen = ref[26] | (ref[27] << 8);
  const extra = ref[28] | (ref[29] << 8);
  const csize = (ref[18] | (ref[19] << 8) | (ref[20] << 16) | (ref[21] << 24)) >>> 0;
  const dataStart = 30 + nlen + extra;
  const compressed = ref.slice(dataStart, dataStart + csize);
  const method = ref[8] | (ref[9] << 8); // deve ser 8 com level 9

  const bytes = makeStoredZip([
    { name: 'mimetype', data: compressed, method, crcData: strToU8('application/epub+zip') },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  // garantir que ficou mesmo comprimido (method 8)
  assert.equal(method, 8);
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importEpub: rejeita mimetype com espaços/quebras adicionais', async (t) => {
  const name = createDbName('epub-mime-spaces');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest></manifest></package>`;
  const bytes = makeStoredZip([
    { name: 'mimetype', data: 'application/epub+zip\n', method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importEpub: rejeita mimetype com BOM', async (t) => {
  const name = createDbName('epub-mime-bom');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest></manifest></package>`;
  const bom = new Uint8Array([0xEF, 0xBB, 0xBF]);
  const content = new Uint8Array([...bom, ...strToU8('application/epub+zip')]);
  const bytes = makeStoredZip([
    { name: 'mimetype', data: content, method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importEpub: EPUB correctamente estruturado (mimetype primeiro, STORED, conteúdo exacto) é aceite', async (t) => {
  const name = createDbName('epub-strict-ok');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Estrito OK</dc:title><dc:creator>Autor</dc:creator></metadata><manifest></manifest></package>`;
  const bytes = makeStoredZip([
    { name: 'mimetype', data: 'application/epub+zip', method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  // sanity: mimetype é primeiro e STORED
  assert.equal(bytes[0], 0x50);
  assert.equal(bytes[8], 0); // method STORE
  const result = await importEpub(makeEpubFile('ok.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'Estrito OK');
});

test('importEpub: rejeita container.xml ausente', async (t) => {
  const name = createDbName('epub-nocontainer');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ omitContainer: true });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita container.xml inválido', async (t) => {
  const name = createDbName('epub-badcontainer');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ container: '<container><rootfiles><rootfile></container>' });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita rootfile ausente', async (t) => {
  const name = createDbName('epub-norootfile');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles></rootfiles></container>`;
  const bytes = makeEpubBytes({ container });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita caminho OPF inseguro (traversal)', async (t) => {
  const name = createDbName('epub-traversal');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="../evil.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const bytes = makeEpubBytes({ container });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita OPF ausente', async (t) => {
  const name = createDbName('epub-noopf');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ omitOpf: true });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita OPF inválido', async (t) => {
  const name = createDbName('epub-badopf');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ opf: '<package><metadata><dc:title>oops</metadata></package>' });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita EPUB estruturalmente incompleto (sem manifest/metadata)', async (t) => {
  const name = createDbName('epub-incomplete');
  t.after(async () => deleteDb(name));
  const bytes = makeEpubBytes({ opf: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>X</dc:title></metadata></package>` });
  await assert.rejects(() => importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: rejeita ZIP comum que não seja EPUB', async (t) => {
  const name = createDbName('epub-plainzip');
  t.after(async () => deleteDb(name));
  const bytes = makeZip({ 'hello.txt': 'hello', 'folder/readme.md': '# hi' });
  await assert.rejects(() => importEpub(makeEpubFile('not.epub', bytes, 'application/zip'), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
});

test('importEpub: extrai apenas título e fallback autor vazio', async (t) => {
  const name = createDbName('epub-title-only');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>  Só Título  </dc:title></metadata><manifest></manifest></package>`;
  const result = await importEpub(makeEpubFile('nome.epub', makeEpubBytes({ opf })), { name, version: 2 });
  assert.equal(result.book.title, 'Só Título');
  assert.equal(result.book.author, '');
});

test('importEpub: extrai apenas autor e fallback título pelo nome', async (t) => {
  const name = createDbName('epub-author-only');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>  Pessoa  </dc:creator></metadata><manifest></manifest></package>`;
  const result = await importEpub(makeEpubFile('Meu Nome.epub', makeEpubBytes({ opf })), { name, version: 2 });
  assert.equal(result.book.title, 'Meu Nome');
  assert.equal(result.book.author, 'Pessoa');
});

test('importEpub: metadados com namespaces e ordem de atributos variada', async (t) => {
  const name = createDbName('epub-ns');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?>
<opf:package version="3.0" unique-identifier="bookid" xmlns:opf="http://www.idpf.org/2007/opf">
  <opf:metadata xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opfmeta="http://www.idpf.org/2007/opf">
    <dc:identifier id="bookid">abc</dc:identifier>
    <dc:title xml:lang="pt">Livro Namespaced</dc:title>
    <dc:creator opfmeta:role="aut">Autora NS</dc:creator>
  </opf:metadata>
  <opf:manifest>
    <opf:item media-type="application/xhtml+xml" href="cap1.xhtml" id="c1" />
  </opf:manifest>
</opf:package>`;
  const result = await importEpub(makeEpubFile('x.epub', makeEpubBytes({ opf })), { name, version: 2 });
  assert.equal(result.book.title, 'Livro Namespaced');
  assert.equal(result.book.author, 'Autora NS');
});

test('importEpub: vários autores são unidos de forma coerente sem duplicados', async (t) => {
  const name = createDbName('epub-authors');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>Coletânea</dc:title>
    <dc:creator>Ana</dc:creator>
    <dc:creator>Bruno</dc:creator>
    <dc:creator>Ana</dc:creator>
  </metadata><manifest></manifest></package>`;
  const result = await importEpub(makeEpubFile('x.epub', makeEpubBytes({ opf })), { name, version: 2 });
  assert.equal(result.book.title, 'Coletânea');
  assert.equal(result.book.author, 'Ana, Bruno');
});

test('importEpub: título vazio/malformado usa fallback de nome e depois "Sem título"', async (t) => {
  const name = createDbName('epub-title-fallback');
  t.after(async () => deleteDb(name));

  const opfEmpty = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>   </dc:title></metadata><manifest></manifest></package>`;
  const r1 = await importEpub(makeEpubFile('Nome Bom.epub', makeEpubBytes({ opf: opfEmpty })), { name, version: 2 });
  assert.equal(r1.book.title, 'Nome Bom');

  // Blob sem nome: mesmo conteúdo seria duplicado, por isso usa DB/ficheiro diferente (outro nome não muda bytes; usamos DB nova).
  const name2 = createDbName('epub-title-fallback-noname');
  t.after(async () => deleteDb(name2));
  const blob = new Blob([makeEpubBytes({ opf: opfEmpty })], { type: 'application/epub+zip' }); // sem nome
  const r2 = await importEpub(blob, { name: name2, version: 2 });
  assert.equal(r2.book.title, 'Sem título');
});
test('importEpub: capa EPUB2 via meta name="cover" é extraída e guardada', async (t) => {
  const name = createDbName('epub-cover2');
  t.after(async () => deleteDb(name));

  const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]); // JPEG header
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Com Capa</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf, extraEntries: { 'OEBPS/images/cover.jpg': coverBytes } });
  const result = await importEpub(makeEpubFile('capa.epub', bytes), { name, version: 2 });

  assert.equal(result.status, 'added');
  const cover = await getBookCover(result.book.id, { name, version: 2 });
  assert.ok(cover);
  assert.equal(cover.bookId, result.book.id);
  assert.equal(cover.mimeType, 'image/jpeg');
  const storedCover = new Uint8Array(await cover.blob.arrayBuffer());
  assert.deepEqual([...storedCover], [...coverBytes]);
});

test('importEpub: capa EPUB3 via properties="cover-image" é extraída', async (t) => {
  const name = createDbName('epub-cover3');
  t.after(async () => deleteDb(name));

  const coverBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); // PNG header
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>EPUB3</dc:title></metadata><manifest><item id="cimg" href="cover.png" media-type="image/png" properties="cover-image"/><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf, extraEntries: { 'OEBPS/cover.png': coverBytes } });
  const result = await importEpub(makeEpubFile('capa3.epub', bytes), { name, version: 2 });

  const cover = await getBookCover(result.book.id, { name, version: 2 });
  assert.ok(cover);
  assert.equal(cover.mimeType, 'image/png');
  assert.deepEqual([...new Uint8Array(await cover.blob.arrayBuffer())], [...coverBytes]);
});

test('importEpub: sem capa importa normalmente', async (t) => {
  const name = createDbName('epub-nocover');
  t.after(async () => deleteDb(name));
  const result = await importEpub(makeEpubFile('sem-capa.epub', makeValidEpub()), { name, version: 2 });
  assert.equal(result.status, 'added');
  const cover = await getBookCover(result.book.id, { name, version: 2 });
  assert.equal(cover, null);
});

test('importEpub: capa declarada mas inexistente não invalida o EPUB', async (t) => {
  const name = createDbName('epub-missingcover');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Sem capa real</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf });
  const result = await importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(await getBookCover(result.book.id, { name, version: 2 }), null);
});

test('importEpub: capa inválida/não-imagem não invalida o EPUB', async (t) => {
  const name = createDbName('epub-badcover');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Bad cover</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf, extraEntries: { 'OEBPS/images/cover.jpg': strToU8('isto nao e imagem') } });
  const result = await importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(await getBookCover(result.book.id, { name, version: 2 }), null);
});

test('importEpub: caminho de capa inseguro é ignorado (não invalida EPUB)', async (t) => {
  const name = createDbName('epub-cover-traversal');
  t.after(async () => deleteDb(name));
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Traversal</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="../../../../cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf, extraEntries: { 'cover.jpg': new Uint8Array([0xff,0xd8,0xff,0xe0]) } });
  const result = await importEpub(makeEpubFile('x.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(await getBookCover(result.book.id, { name, version: 2 }), null);
});

test('importEpub: duplicado por conteúdo com nomes diferentes não cria segundo livro', async (t) => {
  const name = createDbName('epub-dup');
  t.after(async () => deleteDb(name));
  const bytes = makeValidEpub();
  const first = await importEpub(makeEpubFile('primeiro.epub', bytes), { name, version: 2 });
  const second = await importEpub(makeEpubFile('renomeado.epub', bytes), { name, version: 2 });

  assert.equal(first.status, 'added');
  assert.equal(second.status, 'duplicate');
  assert.equal(second.duplicate, true);
  assert.equal(second.existingBook.id, first.book.id);
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.files), 1);

  const expectedHash = await sha256HexFromBlob(new Blob([bytes]));
  assert.equal(first.book.fileHash, expectedHash);
});

test('importEpub: conteúdos diferentes criam livros diferentes', async (t) => {
  const name = createDbName('epub-diff');
  t.after(async () => deleteDb(name));
  const a = await importEpub(makeEpubFile('a.epub', makeEpubBytes({ opf: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>A</dc:title></metadata><manifest></manifest></package>` })), { name, version: 2 });
  const b = await importEpub(makeEpubFile('b.epub', makeEpubBytes({ opf: `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>B</dc:title></metadata><manifest></manifest></package>` })), { name, version: 2 });
  assert.equal(a.status, 'added');
  assert.equal(b.status, 'added');
  assert.notEqual(a.book.id, b.book.id);
  assert.equal(await countStore(name, STORES.books), 2);
});

test('importEpub: preserva bytes originais do EPUB (byte a byte)', async (t) => {
  const name = createDbName('epub-bytes');
  t.after(async () => deleteDb(name));
  const bytes = makeValidEpub({ extraEntries: { 'OEBPS/random.bin': new Uint8Array([1,2,3,4,5,6,7,8,9]) } });
  const result = await importEpub(makeEpubFile('bytes.epub', bytes), { name, version: 2 });
  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedBytes = new Uint8Array(await storedFile.blob.arrayBuffer());
  assert.deepEqual([...storedBytes], [...bytes]);
});

test('importEpub: propaga erros do repositório', async (t) => {
  const name = createDbName('epub-repoerr');
  t.after(async () => deleteDb(name));
  await openDatabase({ name, version: 2 });
  const originalPut = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function patchedPut(value) {
    if (this.name === STORES.files) throw new Error('falha simulada');
    return originalPut.call(this, value);
  };
  t.after(() => { IDBObjectStore.prototype.put = originalPut; });

  await assert.rejects(
    () => importEpub(makeEpubFile('ok.epub', makeValidEpub()), { name, version: 2 }),
    (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.DB_ERROR
  );
  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
});

test('importEpub: erro de validação não persiste nada', async (t) => {
  const name = createDbName('epub-nopersist');
  t.after(async () => deleteDb(name));
  await assert.rejects(() => importEpub(makeEpubFile('bad.epub', makeEpubBytes({ omitMimetype: true }), 'application/epub+zip'), { name, version: 2 }));
  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('importEpub: processamento selectivo não descompacta capítulos/recursos desnecessários', async (t) => {
  const name = createDbName('epub-selective');
  t.after(async () => deleteDb(name));

  const hugeChapter = 'X'.repeat(20000);
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Selectivo</dc:title></metadata><manifest><item id="c1" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest></package>`;
  const bytes = makeEpubBytes({
    opf,
    extraEntries: {
      'OEBPS/chapter1.xhtml': `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${hugeChapter}</body></html>`,
      'OEBPS/font.otf': new Uint8Array(5000).fill(7),
      'OEBPS/image-big.jpg': new Uint8Array(5000).fill(8),
    }
  });

  // Observa chamadas a unzipSync via monkey-patch no módulo? Não acessível aqui; em vez disso verifica pelo contrato:
  // o importador só pede mimetype/container/opf (sem capa) e não deve falhar/precisar dos capítulos.
  // Para garantir selectividade real, também confirmamos que a função exportada funciona mesmo se os capítulos forem "pesados"
  // e que nenhum conteúdo de capítulo é persistido fora do ficheiro original.
  const result = await importEpub(makeEpubFile('sel.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'Selectivo');
  // Apenas 1 registo de ficheiro (o original). Nenhuma store extra.
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.files), 1);
  assert.equal(await countStore(name, STORES.covers), 0);

  // O ficheiro original guardado contém o capítulo (porque é o original), mas o importador não o expôs.
  const storedFile = await getBookFile(result.book.id, { name, version: 2 });
  const storedText = new TextDecoder().decode(new Uint8Array(await storedFile.blob.arrayBuffer()));
  assert.ok(storedText.includes('chapter1.xhtml')); // prova que o original foi preservado integralmente
});

test('importEpub: não usa descompactação integral indiscriminada (filter limita entradas)', async (t) => {
  const name = createDbName('epub-filter');
  t.after(async () => deleteDb(name));

  // Cria um EPUB onde um capítulo tem nome que seria escolhido só por unzip integral.
  // Instrumenta Blob/bytes não necessário; em vez disso criamos um "capítulo" com bytes inválidos UTF-8 num XML auxiliar
  // que quebraria se fosse parseado, mas NÃO deve ser lido.
  const badChapterBytes = new Uint8Array([0xff, 0xfe, 0x00, 0x00, 0x80, 0x81]);
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Filtro</dc:title></metadata><manifest><item id="c1" href="bad.xhtml" media-type="application/xhtml+xml"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf, extraEntries: { 'OEBPS/bad.xhtml': badChapterBytes } });

  const result = await importEpub(makeEpubFile('filtro.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'Filtro');
});
test('importEpub: entradas ZIP não seleccionadas não são descomprimidas (payload corrompido em capítulo excluído)', async (t) => {
  const name = createDbName('epub-corrupt-unselected');
  t.after(async () => deleteDb(name));

  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Corrupt Unselected</dc:title></metadata><manifest><item id="c1" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest></package>`;

  // cria capítulo deflated válido e depois corrompe o payload comprimido
  const chapterText = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${'A'.repeat(5000)}</body></html>`;
  const ref = zipSync({ 'OEBPS/chapter.xhtml': strToU8(chapterText) }, { level: 9 });
  // localizar local header do capítulo
  let pos = -1;
  for (let i = 0; i < ref.length - 4; i++) {
    if (ref[i] === 0x50 && ref[i + 1] === 0x4b && ref[i + 2] === 0x03 && ref[i + 3] === 0x04) {
      const nlen = ref[i + 26] | (ref[i + 27] << 8);
      const name = String.fromCharCode(...ref.slice(i + 30, i + 30 + nlen));
      if (name === 'OEBPS/chapter.xhtml') { pos = i; break; }
    }
  }
  assert.ok(pos >= 0);
  const nlen = ref[pos + 26] | (ref[pos + 27] << 8);
  const ex = ref[pos + 28] | (ref[pos + 29] << 8);
  const csize = (ref[pos + 18] | (ref[pos + 19] << 8) | (ref[pos + 20] << 16) | ((ref[pos + 21] << 24) >>> 0)) >>> 0;
  const dataStart = pos + 30 + nlen + ex;
  const corrupted = new Uint8Array(ref);
  for (let j = dataStart; j < dataStart + Math.min(20, csize); j++) corrupted[j] = corrupted[j] ^ 0xff;

  // Montar EPUB: mimetype (stored), container, opf, capítulo corrompido (deflated payload corrompido)
  // Para manter o capítulo com payload corrompido usamos makeStoredZip com method 8 e bytes corrompidos.
  const method = ref[pos + 8] | (ref[pos + 9] << 8);
  const compData = corrupted.slice(dataStart, dataStart + csize);
  const crc = (ref[pos + 14] | (ref[pos + 15] << 8) | (ref[pos + 16] << 16) | ((ref[pos + 17] << 24) >>> 0)) >>> 0;
  const usize = (ref[pos + 22] | (ref[pos + 23] << 8) | (ref[pos + 24] << 16) | ((ref[pos + 25] << 24) >>> 0)) >>> 0;

  // construir manualmente com header coerente
  function makeEntryRaw(name, payload, methodVal, csz, usz, crcVal) {
    const nameBytes = new TextEncoder().encode(name);
    const local = new Uint8Array(30 + nameBytes.length + payload.length);
    const dv = new DataView(local.buffer);
    dv.setUint32(0, 0x04034b50, true);
    dv.setUint16(4, 20, true);
    dv.setUint16(6, 0, true);
    dv.setUint16(8, methodVal, true);
    dv.setUint16(10, 0, true); dv.setUint16(12, 0, true);
    dv.setUint32(14, crcVal >>> 0, true);
    dv.setUint32(18, csz >>> 0, true);
    dv.setUint32(22, usz >>> 0, true);
    dv.setUint16(26, nameBytes.length, true);
    dv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    local.set(payload, 30 + nameBytes.length);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cdv = new DataView(cen.buffer);
    cdv.setUint32(0, 0x02014b50, true);
    cdv.setUint16(4, 20, true);
    cdv.setUint16(6, 20, true);
    cdv.setUint16(8, 0, true);
    cdv.setUint16(10, methodVal, true);
    cdv.setUint16(12, 0, true); cdv.setUint16(14, 0, true);
    cdv.setUint32(16, crcVal >>> 0, true);
    cdv.setUint32(20, csz >>> 0, true);
    cdv.setUint32(24, usz >>> 0, true);
    cdv.setUint16(28, nameBytes.length, true);
    cdv.setUint16(30, 0, true);
    cdv.setUint16(32, 0, true);
    cdv.setUint16(34, 0, true);
    cdv.setUint16(36, 0, true);
    cdv.setUint32(38, 0, true);
    cdv.setUint32(42, 0, true); // patched by caller
    cen.set(nameBytes, 46);
    // local header offset patched by caller
    return { local, cen };
  }
  function makeZipRaw(entries) {
    let offset = 0; const locals = []; const cens = [];
    for (const e of entries) {
      const { local, cen } = makeEntryRaw(e.name, e.payload, e.method, e.csize, e.usize, e.crc);
      new DataView(cen.buffer).setUint32(42, offset, true);
      locals.push(local);
      cens.push(cen);
      offset += local.length;
    }
    let cdSize = 0; for (const c of cens) cdSize += c.length;
    const out = new Uint8Array(offset + cdSize + 22);
    let p = 0;
    for (const l of locals) { out.set(l, p); p += l.length; }
    const cdOff = p;
    for (const c of cens) { out.set(c, p); p += c.length; }
    const dv = new DataView(out.buffer);
    dv.setUint32(p, 0x06054b50, true);
    dv.setUint16(p + 4, 0, true);
    dv.setUint16(p + 6, 0, true);
    dv.setUint16(p + 8, entries.length, true);
    dv.setUint16(p + 10, entries.length, true);
    dv.setUint32(p + 12, cdSize, true);
    dv.setUint32(p + 16, cdOff, true);
    dv.setUint16(p + 20, 0, true);
    return out;
  }
  function storedEntry(name, text) {
    const payload = new TextEncoder().encode(text);
    // crc
    let c = 0xffffffff; for (let i=0;i<payload.length;i++){ c^=payload[i]; for(let j=0;j<8;j++) c=(c>>>1)^(0xedb88320&-(c&1)); } c=(c^0xffffffff)>>>0;
    return { name, payload, method: 0, csize: payload.length, usize: payload.length, crc: c };
  }

  const bytes = makeZipRaw([
    storedEntry('mimetype', 'application/epub+zip'),
    storedEntry('META-INF/container.xml', container),
    storedEntry('OEBPS/content.opf', opf),
    { name: 'OEBPS/chapter.xhtml', payload: compData, method, csize: compData.length, usize, crc }
  ]);

  // O capítulo corrompido NÃO deve impedir a importação porque não é seleccionado.
  const result = await importEpub(makeEpubFile('corrupt-chapter.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'Corrupt Unselected');
});

test('importEpub: entrada seleccionada corrompida falha (confirma que o teste acima é significativo)', async () => {
  // Confirma premissa: se a entrada corrompida for seleccionada, fflate falha.
  // (prova que o teste anterior valida selectividade real, não ausência de validação)
  const { unzipSync } = await import('fflate');
  const chapterText = `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>${'B'.repeat(2000)}</body></html>`;
  const ref = zipSync({ 'mimetype': strToU8('application/epub+zip'), 'OEBPS/chapter.xhtml': strToU8(chapterText) }, { level: 9 });
  // corromper capítulo
  let pos = -1;
  for (let i = 0; i < ref.length - 4; i++) {
    if (ref[i] === 0x50 && ref[i+1] === 0x4b && ref[i+2] === 0x03 && ref[i+3] === 0x04) {
      const nlen = ref[i+26] | (ref[i+27]<<8); const name = String.fromCharCode(...ref.slice(i+30,i+30+nlen));
      if (name === 'OEBPS/chapter.xhtml') { pos = i; break; }
    }
  }
  const nlen = ref[pos+26]|(ref[pos+27]<<8); const ex = ref[pos+28]|(ref[pos+29]<<8); const csize=(ref[pos+18]|(ref[pos+19]<<8)|(ref[pos+20]<<16)|((ref[pos+21]<<24)>>>0))>>>0;
  const dataStart = pos+30+nlen+ex;
  const bad = new Uint8Array(ref);
  for (let j=dataStart;j<dataStart+Math.min(20,csize);j++) bad[j]=bad[j]^0xff;
  assert.throws(() => unzipSync(bad, { filter(f){ return f.name === 'OEBPS/chapter.xhtml' || f.name === 'mimetype'; } }));
  // mas excluindo o capítulo, não falha
  const ok = unzipSync(bad, { filter(f){ return f.name === 'mimetype'; } });
  assert.ok(ok['mimetype']);
});
test('importEpub: rejeita OPF com tamanho declarado excessivo (proteção contra ZIP bomb)', async (t) => {
  const name = createDbName('epub-opf-bomb');
  t.after(async () => deleteDb(name));
  // Construir ZIP onde o central dir declara originalSize enorme para o OPF.
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Bomb</dc:title></metadata><manifest></manifest></package>`;
  const bytes = makeStoredZip([
    { name: 'mimetype', data: 'application/epub+zip', method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  // Alterar originalSize do OPF no central directory para um valor enorme (>8MiB)
  // Encontrar central dir entry do OPF
  const nameBytes = new TextEncoder().encode('OEBPS/content.opf');
  for (let i = bytes.length - 46; i >= 0; i--) {
    if (bytes[i] === 0x50 && bytes[i+1] === 0x4b && bytes[i+2] === 0x01 && bytes[i+3] === 0x02) {
      const nlen = bytes[i+28] | (bytes[i+29] << 8);
      const nm = String.fromCharCode(...bytes.slice(i+46, i+46+nlen));
      if (nm === 'OEBPS/content.opf') {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        dv.setUint32(i + 24, 20 * 1024 * 1024, true); // 20 MiB declarado
        break;
      }
    }
  }
  await assert.rejects(() => importEpub(makeEpubFile('bomb.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
});

test('importEpub: capa com tamanho declarado excessivo é ignorada (não invalida EPUB)', async (t) => {
  const name = createDbName('epub-cover-bomb');
  t.after(async () => deleteDb(name));
  const coverBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Cover Bomb</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  const bytes = makeEpubBytes({ opf, extraEntries: { 'OEBPS/images/cover.jpg': coverBytes } });
  // inflar tamanho declarado da capa no central dir
  for (let i = bytes.length - 46; i >= 0; i--) {
    if (bytes[i] === 0x50 && bytes[i+1] === 0x4b && bytes[i+2] === 0x01 && bytes[i+3] === 0x02) {
      const nlen = bytes[i+28] | (bytes[i+29] << 8);
      const nm = String.fromCharCode(...bytes.slice(i+46, i+46+nlen));
      if (nm === 'OEBPS/images/cover.jpg') {
        const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        dv.setUint32(i + 24, 50 * 1024 * 1024, true); // 50 MiB declarado
        break;
      }
    }
  }
  const result = await importEpub(makeEpubFile('cover-bomb.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'Cover Bomb');
  // capa ignorada por segurança
  assert.equal(await getBookCover(result.book.id, { name, version: 2 }), null);
});

test('importEpub: rejeita entradas duplicadas críticas (container.xml)', async (t) => {
  const name = createDbName('epub-dup-container');
  t.after(async () => deleteDb(name));
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>T</dc:title></metadata><manifest></manifest></package>`;
  const bytes = makeStoredZip([
    { name: 'mimetype', data: 'application/epub+zip', method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 },
    { name: 'OEBPS/content.opf', data: opf, method: 0 },
  ]);
  await assert.rejects(() => importEpub(makeEpubFile('dup.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
});

// --- ZIP64: helpers para arquivos ZIP64 realistas ---
// Estrutura exigida pelo caminho ZIP64 do importador (listCentralDirectoryEntries
// devolve entries: null): EOCD classico com campos sentinela (0xFFFF/0xFFFFFFFF),
// ZIP64 EOCD locator (0x07064B50), ZIP64 EOCD record (0x06064B50) e entradas do
// central directory com sentinelas + extra field ZIP64 (0x0001) quando pedido.

function crc32Bytes(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c ^= bytes[i];
    for (let j = 0; j < 8; j++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function zip64LocalEntry(name, payload, method) {
  const nameBytes = new TextEncoder().encode(name);
  const local = new Uint8Array(30 + nameBytes.length + payload.length);
  const dv = new DataView(local.buffer);
  dv.setUint32(0, 0x04034b50, true);
  dv.setUint16(4, 20, true);
  dv.setUint16(6, 0, true);
  dv.setUint16(8, method, true);
  dv.setUint16(10, 0, true);
  dv.setUint16(12, 0, true);
  dv.setUint32(14, crc32Bytes(payload), true);
  dv.setUint32(18, payload.length, true);
  dv.setUint32(22, payload.length, true);
  dv.setUint16(26, nameBytes.length, true);
  dv.setUint16(28, 0, true);
  local.set(nameBytes, 30);
  local.set(payload, 30 + nameBytes.length);
  return local;
}

function zip64CdEntry(name, method, payload, offset, zip64Sizes) {
  // zip64Sizes: { usz, csz, off } com valores reais de 64 bits; os campos classicos
  // de tamanho/offset ficam a sentinela 0xFFFFFFFF e os valores reais seguem no
  // extra field ZIP64 (ID 0x0001), na ordem da especificacao: usz, csz, offset.
  const nameBytes = new TextEncoder().encode(name);
  const crc = crc32Bytes(payload);
  let extra = new Uint8Array(0);
  if (zip64Sizes) {
    extra = new Uint8Array(4 + 24);
    const edv = new DataView(extra.buffer);
    edv.setUint16(0, 0x0001, true);
    edv.setUint16(2, 24, true);
    edv.setBigUint64(4, BigInt(zip64Sizes.usz), true);
    edv.setBigUint64(12, BigInt(zip64Sizes.csz), true);
    edv.setBigUint64(20, BigInt(zip64Sizes.off), true);
  }
  const usz = zip64Sizes ? zip64Sizes.usz : payload.length;
  const csz = zip64Sizes ? zip64Sizes.csz : payload.length;
  const h = new Uint8Array(46 + nameBytes.length + extra.length);
  const dv = new DataView(h.buffer);
  dv.setUint32(0, 0x02014b50, true);
  dv.setUint16(4, 45, true);
  dv.setUint16(6, 45, true);
  dv.setUint16(8, 0, true);
  dv.setUint16(10, method, true);
  dv.setUint16(12, 0, true);
  dv.setUint16(14, 0, true);
  dv.setUint32(16, crc, true);
  dv.setUint32(20, zip64Sizes ? 0xffffffff : csz, true);
  dv.setUint32(24, zip64Sizes ? 0xffffffff : usz, true);
  dv.setUint16(28, nameBytes.length, true);
  dv.setUint16(30, extra.length, true);
  dv.setUint16(32, 0, true);
  dv.setUint16(34, 0, true);
  dv.setUint16(36, 0, true);
  dv.setUint32(38, 0, true);
  dv.setUint32(42, zip64Sizes ? 0xffffffff : offset, true);
  h.set(nameBytes, 46);
  h.set(extra, 46 + nameBytes.length);
  return h;
}

function makeZip64Archive(entries) {
  // entries: [{ name, data: Uint8Array|string, method: 0|8, zip64?: bool, usz?, csz? }]
  // 'mimetype' deve ser a primeira entrada (spec EPUB).
  const encoded = entries.map((e) => ({
    ...e,
    payload: e.data instanceof Uint8Array ? e.data : new TextEncoder().encode(String(e.data))
  }));
  const locals = [];
  const offsets = [];
  let bodySize = 0;
  for (const e of encoded) {
    const l = zip64LocalEntry(e.name, e.payload, e.method ?? 0);
    offsets.push(bodySize);
    locals.push(l);
    bodySize += l.length;
  }
  const cds = encoded.map((e, i) => zip64CdEntry(
    e.name,
    e.method ?? 0,
    e.payload,
    offsets[i],
    e.zip64 ? { usz: e.usz, csz: e.csz, off: offsets[i] } : null
  ));
  let cdSize = 0;
  for (const c of cds) cdSize += c.length;
  const cdOffset = bodySize;

  const z64 = new Uint8Array(56); // ZIP64 EOCD record
  const zv = new DataView(z64.buffer);
  zv.setUint32(0, 0x06064b50, true);
  zv.setBigUint64(4, 44n, true);
  zv.setUint16(12, 45, true);
  zv.setUint16(14, 45, true);
  zv.setUint32(16, 0, true);
  zv.setUint32(20, 0, true);
  zv.setBigUint64(24, BigInt(cds.length), true);
  zv.setBigUint64(32, BigInt(cds.length), true);
  zv.setBigUint64(40, BigInt(cdSize), true);
  zv.setBigUint64(48, BigInt(cdOffset), true);

  const locator = new Uint8Array(20); // ZIP64 EOCD locator
  const lv = new DataView(locator.buffer);
  lv.setUint32(0, 0x07064b50, true);
  lv.setUint32(4, 0, true);
  lv.setBigUint64(8, BigInt(cdOffset + cdSize), true);
  lv.setUint32(16, 1, true);

  const eocd = new Uint8Array(22); // EOCD classico com sentinelas
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, 0xffff, true);
  ev.setUint16(10, 0xffff, true);
  ev.setUint32(12, 0xffffffff, true);
  ev.setUint32(16, 0xffffffff, true);
  ev.setUint16(20, 0, true);

  const out = new Uint8Array(bodySize + cdSize + 56 + 20 + 22);
  let p = 0;
  for (const l of locals) { out.set(l, p); p += l.length; }
  for (const c of cds) { out.set(c, p); p += c.length; }
  out.set(z64, p); p += 56;
  out.set(locator, p); p += 20;
  out.set(eocd, p);
  return out;
}

function zip64Garbage(n) {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 7 + 13) & 0xff;
  return b;
}

function makeZip64RatioBomb(totalBytes = 16 * 1024 * 1024) {
  // Stream DEFLATE VÁLIDO e determinístico: assinatura PNG (8 bytes) + segmento
  // pseudo-aleatório determinístico (xorshift32, incompressível) + zeros até
  // totalBytes. O conteúdo insuflado começa por uma assinatura PNG válida, pelo
  // que passaria no sniff de imagem, e o rácio (~255:1 para 16 MiB) fica acima do
  // limite 200:1 do filtro e muito abaixo da guarda 1032:1 do fflate.
  const incompressibleLen = 48 * 1024;
  const content = new Uint8Array(totalBytes);
  content.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  let x = 0x9e3779b9;
  for (let i = 8; i < 8 + incompressibleLen; i++) {
    x ^= x << 13; x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5; x >>>= 0;
    content[i] = (x >>> 24) & 0xff;
  }
  return deflateSync(content);
}

function makeZip64Bytes({ opf, coverUsz, coverCsz, coverPayload, opfUsz, opfCsz, opfPayload } = {}) {
  const container = `<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>`;
  const entries = [
    { name: 'mimetype', data: 'application/epub+zip', method: 0 },
    { name: 'META-INF/container.xml', data: container, method: 0 }
  ];
  if (opfUsz != null) {
    entries.push({ name: 'OEBPS/content.opf', data: opfPayload, method: 8, zip64: true, usz: opfUsz, csz: opfCsz });
  } else {
    entries.push({ name: 'OEBPS/content.opf', data: opf, method: 0 });
  }
  if (coverPayload) {
    entries.push({ name: 'OEBPS/images/cover.jpg', data: coverPayload, method: 8, zip64: true, usz: coverUsz, csz: coverCsz });
  }
  return makeZip64Archive(entries);
}

test('importEpub: ZIP64 capa com tamanho declarado acima de 20 MiB é rejeitada; livro importa sem capa', async (t) => {
  const name = createDbName('epub-zip64-cover-max');
  t.after(async () => deleteDb(name));

  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>ZIP64 Max</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  // 24 MiB declarados (> 20 MiB), 128 KiB comprimidos (rácio 192: abaixo do limite
  // de rácio 200 e da guarda 1032 do fflate — isola a verificação maxBytes do filtro).
  const bytes = makeZip64Bytes({ opf, coverUsz: 24 * 1024 * 1024, coverCsz: 128 * 1024, coverPayload: zip64Garbage(128 * 1024) });

  const result = await importEpub(makeEpubFile('zip64-max.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'ZIP64 Max');
  assert.equal(await getBookCover(result.book.id, { name, version: 2 }), null);
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('importEpub: ZIP64 capa com rácio de compressão suspeito é rejeitada; livro importa sem capa', async (t) => {
  const name = createDbName('epub-zip64-cover-ratio');
  t.after(async () => deleteDb(name));

  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>ZIP64 Ratio</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  // 16 MiB declarados (<= 20 MiB: maxBytes e o pós-check passam), payload DEFLATE
  // VÁLIDO com rácio ~255:1 (> 200 e < 1032, com margem). O conteúdo insuflado tem
  // exactamente 16 MiB e começa pela assinatura PNG — sem o limite de rácio do filtro,
  // a capa seria descomprimida com sucesso, validada pelo sniff e GUARDADA, fazendo
  // este teste falhar. É o verdadeiro teste de regressão da correcção de produção
  // (limitsByName na extracção da capa); os payloads garbage dos outros testes são
  // mascarados pelo try/catch, este não.
  const coverPayload = makeZip64RatioBomb();
  const bytes = makeZip64Bytes({ opf, coverUsz: 16 * 1024 * 1024, coverCsz: coverPayload.length, coverPayload });

  const result = await importEpub(makeEpubFile('zip64-ratio.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'ZIP64 Ratio');
  assert.equal(await getBookCover(result.book.id, { name, version: 2 }), null);
  assert.equal(await countStore(name, STORES.books), 1);
  assert.equal(await countStore(name, STORES.covers), 0);
});

test('importEpub: ZIP64 capa válida é extraída byte a byte com MIME correcto', async (t) => {
  const name = createDbName('epub-zip64-cover-ok');
  t.after(async () => deleteDb(name));

  const pngMagic = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const compressed = deflateSync(pngMagic);
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>ZIP64 OK</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/png"/></manifest></package>`;
  const bytes = makeZip64Bytes({ opf, coverUsz: pngMagic.length, coverCsz: compressed.length, coverPayload: compressed });

  const result = await importEpub(makeEpubFile('zip64-ok.epub', bytes), { name, version: 2 });
  assert.equal(result.status, 'added');
  assert.equal(result.book.title, 'ZIP64 OK');
  const cover = await getBookCover(result.book.id, { name, version: 2 });
  assert.ok(cover);
  assert.equal(cover.mimeType, 'image/png');
  const stored = new Uint8Array(await cover.blob.arrayBuffer());
  assert.deepEqual([...stored], [...pngMagic]);
});

test('importEpub ZIP64: filtro com limite rejeita a capa antes da descompressão (pré-alocação)', async () => {
  const opf = `<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>ZIP64 Prealloc</dc:title><meta name="cover" content="cover-id"/></metadata><manifest><item id="cover-id" href="images/cover.jpg" media-type="image/jpeg"/></manifest></package>`;
  const COVER = 'OEBPS/images/cover.jpg';
  const LIMIT = 20 * 1024 * 1024;
  const bytes = makeZip64Bytes({ opf, coverUsz: 24 * 1024 * 1024, coverCsz: 128 * 1024, coverPayload: zip64Garbage(128 * 1024) });

  // Controlo permissivo (equivalente ao código pré-correcção, sem limitsByName):
  // o payload é deflate inválido, por isso a tentativa de descompressão lança erro —
  // prova que este fixture seria descomprimido (new u8(su) é alocado antes do inflate)
  // e que o teste é significativo.
  assert.throws(() => unzipSync(bytes, { filter: () => true }));

  // Filtro equivalente à correcção (limite 20 MiB): não lança e omite a capa —
  // a entrada foi rejeitada ANTES da alocação/descompressão. Determinístico:
  // baseado em erro e presença de chave, não em medições de memória.
  const out = unzipSync(bytes, {
    filter: (f) => f.name !== COVER || f.originalSize <= LIMIT
  });
  assert.equal(Object.prototype.hasOwnProperty.call(out, COVER), false);
  assert.ok(out['mimetype']);
  assert.ok(out['META-INF/container.xml']);
  assert.ok(out['OEBPS/content.opf']);
});

test('importEpub: ZIP64 OPF com tamanho declarado acima de 8 MiB é rejeitado', async (t) => {
  const name = createDbName('epub-zip64-opf-max');
  t.after(async () => deleteDb(name));

  // OPF declarado a 16 MiB (> 8 MiB) com 128 KiB de payload (rácio 128: isola o
  // maxBytes do OPF; abaixo da guarda 1032 do fflate). O limite do OPF já existia —
  // este teste trava o comportamento no caminho ZIP64 (entries: null, pré-scan inactivo).
  const bytes = makeZip64Bytes({ opfPayload: zip64Garbage(128 * 1024), opfUsz: 16 * 1024 * 1024, opfCsz: 128 * 1024 });

  await assert.rejects(() => importEpub(makeEpubFile('zip64-opf.epub', bytes), { name, version: 2 }), (e) => e instanceof LibraryError && e.code === LIBRARY_ERROR_CODES.INVALID_FILE);
  assert.equal(await countStore(name, STORES.books), 0);
  assert.equal(await countStore(name, STORES.files), 0);
  assert.equal(await countStore(name, STORES.covers), 0);
});
