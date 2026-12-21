# modules/library

**Responsabilidade:** biblioteca do utilizador — importar, listar, pesquisar, filtrar e remover livros; metadados (título, autor, formato, categoria, capa); estado de leitura.

**Estado:** planeado. Ainda sem código.

**Depende de:** `services/db.js` (IndexedDB). Não depende de `reader` nem de `audio`.

**Ficheiros previstos:** `book-repository.js` (acesso a `books` e `files`), `importer.js` (validação e metadados de PDF/EPUB/TXT), `index.js` (API pública do módulo).
