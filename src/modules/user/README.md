# modules/user

**Responsabilidade:** identidade local do utilizador — o nome pedido no primeiro acesso e usado na saudação do ecrã inicial. Sem contas, sem autenticação.

**Estado:** funcional. API pública: `getUserName()`, `hasUserName()`, `saveUserName(nome)`, `clearUserName()`.

**Armazenamento:** LocalStorage (`bookly:user`, JSON `{ name }`) através de `services/storage.js`. Se o LocalStorage estiver indisponível, o nome sobrevive apenas em memória durante a sessão.

**Futuro:** a edição do nome nas Definições reutiliza `saveUserName` (o valor é simplesmente substituído).
