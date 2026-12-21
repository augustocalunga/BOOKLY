# Arquitectura do BOOKLY

Aplicação Web de leitura digital: biblioteca de e-books, leitor personalizável e conversão de texto em voz. Mobile first (Chrome Android), sem backend. Tudo corre no navegador e os dados ficam no dispositivo.

**Estado (Tarefa 01):** fundação técnica. Existem a estrutura, a navegação, o dashboard base, os tokens de design e a camada de armazenamento. **Não existem ainda** importação, leitor, TTS nem estatísticas reais.

## 1. Stack

| Camada | Escolha |
| --- | --- |
| Linguagens | HTML5, CSS3, JavaScript (ES Modules) |
| Ferramenta de build | Vite |
| Leitura de PDF / EPUB | PDF.js e EPUB.js (a adicionar quando o leitor for construído) |
| Texto em voz | Web Speech API (`speechSynthesis`) |
| Dados | IndexedDB (livros, ficheiros, marcadores, progresso) e LocalStorage (preferências) |
| Fora do âmbito | React, Vue, Angular, MongoDB, Firebase, qualquer backend |

O único pacote instalado é o `vite` (devDependency). `pdfjs-dist` e `epubjs` **não** estão instalados de propósito: só entram quando o módulo `reader` os usar.

## 2. Estrutura de pastas

```
BOOKLY/
├─ index.html                 Documento único; carrega src/main.js
├─ vite.config.js
├─ package.json
├─ public/favicon.svg         Ficheiros servidos tal como estão
├─ scripts/check-project.mjs  Verificação da configuração (npm run check)
├─ docs/architecture.md       Este documento
└─ src/
   ├─ main.js                 Ponto de entrada: importa estilos e arranca a app
   ├─ app/                    Arranque, rotas, router e estrutura base (shell)
   ├─ components/             Peças de interface reutilizáveis, sem lógica de negócio
   ├─ pages/                  Um ficheiro por ecrã; compõem componentes e módulos
   ├─ modules/
   │  ├─ library/             Biblioteca: importar, listar, pesquisar, metadados
   │  ├─ reader/              Leitor: PDF, EPUB, TXT, capítulos, marcadores, progresso
   │  ├─ audio/               TTS: reprodução, velocidade, voz, temporizador
   │  └─ personalization/     Preferências: tema, idioma, opções de leitura
   ├─ services/               Acesso ao navegador: storage.js (LocalStorage), db.js (IndexedDB)
   └─ styles/                 tokens.css, base.css, layout.css, components.css
```

### Responsabilidade de cada pasta

- **app/** — liga tudo. `app.js` aplica as preferências, cria a estrutura base e inicia o router. `routes.js` é a fonte única das rotas e da navegação. `shell.js` desenha sidebar, barra superior, área de conteúdo e navegação inferior. `config.js` guarda constantes (nome, chaves de armazenamento, temas).
- **components/** — funções que devolvem nós DOM (`Wordmark`, `NavList`, `PageHeader`, `Section`, `EmptyState`, `icon`). Recebem dados por argumentos e não conhecem módulos nem armazenamento.
- **pages/** — um ecrã por ficheiro (`renderHome`, `renderLibrary`, …). É onde componentes e módulos se encontram.
- **modules/** — domínios funcionais. Cada módulo expõe uma API pública no seu `index.js` e esconde o resto.
- **services/** — única camada que fala directamente com APIs do navegador de armazenamento. Os módulos nunca chamam `indexedDB` nem `localStorage`.
- **styles/** — CSS global com variáveis (tokens). Sem pré-processadores.
- **docs/** — documentação técnica.

### Regras de dependência

```
pages → components, modules
modules → services, config
components → (nada além de outros componentes e dom.js)
services → config
```

- `modules/audio` pode depender de `modules/reader` (texto) e `modules/library` de nada acima dele. Não há dependências circulares.
- Páginas não acedem a `services/` directamente, excepto a de Definições, que mostra o diagnóstico de armazenamento.

## 3. Fluxo de funcionamento

1. `index.html` carrega `src/main.js`.
2. `main.js` importa os estilos e chama `startApp(#app)`.
3. `initPersonalization()` lê as preferências do LocalStorage e define `data-theme` e `lang` no `<html>`.
4. `createShell()` desenha a estrutura base e as duas navegações.
5. `createRouter()` lê o hash do endereço (`#/biblioteca`), escolhe a rota e chama `shell.show(rota)`.
6. `shell.show()` desenha a página, actualiza `aria-current` na navegação, o título do documento e move o foco para o `<h1>` (a partir da segunda página).

**Router por hash.** Funciona em qualquer servidor estático e em WebViews, sem regras de reescrita. Consequência: não se usam âncoras `href="#secção"` dentro da aplicação.

**Responsivo.** Mobile first: abaixo de 1024 px mostra barra superior e navegação inferior (5 itens); a partir de 1024 px mostra a sidebar (6 itens). Breakpoints: 600 e 1024 px. A grelha do conteúdo e as margens seguem o Design System (mobile 16 px, tablet 24 px, desktop 40 px; largura máxima 1200 px).

**Temas.** Os três temas (Classic, Play, Night) existem como tokens em `styles/tokens.css`, com os mesmos nomes de variáveis do Figma. O tema activo é o atributo `data-theme`. Ainda não há interface para o trocar.

## 4. Estratégia de armazenamento local

| Dados | Onde | Porquê |
| --- | --- | --- |
| Preferências (tema, idioma, opções de leitura) | LocalStorage, chave `bookly:preferences` | Pequenas, lidas de forma síncrona antes de desenhar a interface |
| Metadados dos livros | IndexedDB, store `books` | Estruturados, indexáveis (título, data) |
| Ficheiros dos livros | IndexedDB, store `files` (Blob) | Binários grandes; LocalStorage não serve |
| Marcadores e posições | IndexedDB, store `bookmarks` (índice por livro) | Muitos registos por livro |
| Progresso de leitura e de áudio | IndexedDB, store `progress` (`id = "livro:tipo"`) | Os dois progressos são independentes |

- `services/db.js` abre a base `bookly` (versão 1) e cria as quatro stores. O esquema é **provisório**: como ainda não há dados de utilizadores, pode ser alterado sem migração; depois da primeira versão publicada, qualquer mudança exige incrementar `dbVersion` e escrever a migração em `onupgradeneeded`.
- Falhas de armazenamento (modo privado, quota cheia) são tratadas: `storage.js` devolve valores por omissão; `openDatabase()` rejeita com erro explícito.
- **Futuro:** pedir armazenamento persistente (`navigator.storage.persist()`) ao importar o primeiro livro, para o Chrome não apagar dados sob pressão de espaço, e mostrar o espaço usado (`navigator.storage.estimate()`).
- **Cópias de segurança:** exportação e restauro serão feitos sobre IndexedDB e LocalStorage; não há servidor.

## 5. Integração futura das bibliotecas

### Leitor (`modules/reader`)

- Interface comum para os renderizadores: abrir, ir para uma posição, informar progresso, destruir. Cada formato tem o seu: `pdf-renderer.js`, `epub-renderer.js`, `txt-renderer.js`.
- PDF tem paginação fixa; EPUB reorganiza o texto. A interface não deve sugerir que os dois se comportam da mesma maneira (por exemplo, margens e tamanho de letra só se aplicam ao EPUB e TXT).
- PDF.js e EPUB.js carregam-se com `import()` dinâmico, só quando o utilizador abre um livro desse formato, para manter leve o arranque. O *worker* do PDF.js é referenciado com `new URL('…', import.meta.url)`, padrão suportado pelo Vite.
- Os ficheiros lidos vêm do IndexedDB como `Blob`, sem rede.

### Áudio (`modules/audio`)

- Usa `window.speechSynthesis` e `SpeechSynthesisUtterance`.
- As vozes carregam de forma assíncrona: ouvir `voiceschanged` antes de listar vozes.
- No Chrome Android a fala tem de começar com um gesto do utilizador, e textos longos falham ou param; o texto será dividido em partes pequenas (`text-chunker.js`) e a retoma será feita por parte, não por palavra.
- Não se promete sincronização palavra a palavra na primeira versão. O progresso de áudio é guardado à parte do de leitura.
- As vozes disponíveis dependem do dispositivo. Se não houver voz para o idioma do livro, a interface deve dizê-lo.

### Biblioteca (`modules/library`)

- Valida o formato (PDF, EPUB, TXT), extrai título e autor quando possível, deteta duplicados e grava em IndexedDB. A remoção da biblioteca nunca apaga o ficheiro original do dispositivo do utilizador.

## 6. Convenções

- Um componente ou página por ficheiro; ficheiros em `kebab-case`; funções de componentes em `PascalCase`, páginas em `renderNome`.
- DOM criado com `h()` (`components/dom.js`). Não usar `innerHTML` com dados do utilizador (`npm run check` bloqueia `innerHTML =`).
- Texto da interface em português; o idioma da interface é independente do idioma dos livros.
- Acessibilidade desde já: `lang`, landmarks (`header`, `nav`, `main`, `aside`), `aria-current`, ligação "Saltar para o conteúdo", foco visível, alvos de toque de 44 px, texto em `rem` e respeito por `prefers-reduced-motion`.
- Não criar botões sem comportamento. Estados sem funcionalidade são texto (estado vazio), não controlos.

## 7. Comandos

```bash
npm install          # instala o Vite
npm run dev          # servidor de desenvolvimento em http://localhost:5173
npm run build        # build de produção na pasta dist/
npm run preview      # serve o build em http://localhost:4173
npm run check        # verifica a configuração (não precisa de npm install)
```

Requer Node.js 20.19+ ou 22.12+ (exigência do Vite 7). Para testar no telemóvel: ligar o telemóvel e o computador à mesma rede Wi‑Fi e abrir no Chrome Android o endereço de rede que o `npm run dev` mostra (a opção `server.host` está activa).

## 8. Limitações conhecidas

- Os pacotes não foram instalados nem o `vite build` foi executado ao criar esta fundação (ambiente sem rede). A aplicação foi testada num Chromium real, servida sem Vite, e `npm run check` passou; falta correr `npm install`, `npm run dev` e `npm run build` na máquina do projecto.
- O código usa o Vite 7. Se uma versão mais recente do Vite estiver instalada, confirmar o guia de migração.
- Ainda não há Web App Manifest nem Service Worker (uso offline e instalação em Android ficam para uma tarefa própria).
- Sem selector de tema e de idioma na interface; o inglês ainda não existe.
- Sem testes automáticos no repositório; `npm run check` cobre só a configuração.
- O `README.md` existente não foi alterado.
