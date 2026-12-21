import { defineConfig } from 'vite';

// Configuração mínima. Decisões:
// - base './'      → os caminhos são relativos; o build funciona em qualquer pasta
//                    (GitHub Pages, servidor estático, WebView).
// - server.host    → expõe o servidor na rede local para testar no Chrome Android.
// - build.target   → ES2020 cobre as versões de Chrome Android ainda em uso.
export default defineConfig({
  base: './',
  server: {
    host: true,
    port: 5173
  },
  preview: {
    host: true,
    port: 4173
  },
  build: {
    target: 'es2020',
    sourcemap: true
  }
});
