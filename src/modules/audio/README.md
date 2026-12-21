# modules/audio

**Responsabilidade:** conversão de texto em voz com a Web Speech API (`speechSynthesis`): reprodução, pausa, velocidade, escolha de voz, temporizador e progresso de áudio (independente do de leitura).

**Estado:** planeado. Ainda sem código.

**Notas técnicas:** as vozes carregam de forma assíncrona (`voiceschanged`); o Chrome Android exige um gesto do utilizador para iniciar a fala e é pouco fiável com textos longos, por isso o texto será dividido em partes.

**Depende de:** `modules/reader` (texto do livro) e `services/db.js` (progresso).

**Ficheiros previstos:** `speech-engine.js`, `text-chunker.js`, `index.js`.
