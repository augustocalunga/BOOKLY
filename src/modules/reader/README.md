# modules/reader

**Responsabilidade:** abrir e mostrar um livro; paginação, capítulos, marcadores, anotações, pesquisa no livro e progresso de leitura.

**Estado:** planeado. Ainda sem código.

**Bibliotecas futuras:** PDF.js (PDF, paginação fixa) e EPUB.js (EPUB, texto reorganizável), carregadas com `import()` dinâmico só quando o utilizador abre um livro desse formato.

**Depende de:** `modules/library` (para obter o livro) e `services/db.js`.

**Ficheiros previstos:** `renderers/pdf-renderer.js`, `renderers/epub-renderer.js`, `renderers/txt-renderer.js` (mesma interface), `reader-session.js`, `index.js`.
