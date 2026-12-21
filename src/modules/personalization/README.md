# modules/personalization

**Responsabilidade:** preferências do utilizador — tema (Classic, Play, Night), idioma da interface e, mais tarde, opções de leitura (tipo de letra, tamanho, espaçamento, margens).

**Estado:** base funcional em `index.js` (carregar, guardar e aplicar tema e idioma). Ainda não há interface para as alterar.

**Armazenamento:** LocalStorage (`bookly:preferences`) através de `services/storage.js`.
