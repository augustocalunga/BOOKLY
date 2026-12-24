// Verifica a configuração do projecto sem precisar de node_modules.
// Uso: npm run check
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const errors = [];
const fail = (message) => errors.push(message);
const exists = (...parts) => fs.existsSync(path.join(root, ...parts));

// 1. package.json
let pkg = {};
try {
  pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
} catch (error) {
  fail(`package.json inválido: ${error.message}`);
}
if (pkg.type !== 'module') fail('package.json: "type" deve ser "module".');
for (const script of ['dev', 'build', 'preview']) {
  if (!pkg.scripts || !pkg.scripts[script]) fail(`package.json: falta o script "${script}".`);
}
const forbidden = ['react', 'react-dom', 'vue', '@angular/core', 'mongodb', 'mongoose', 'firebase'];
const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
for (const name of forbidden) if (allDeps[name]) fail(`Dependência proibida: ${name}`);

// 2. Ficheiros e pastas obrigatórios
const required = [
  'index.html', 'vite.config.js', 'public/favicon.svg', 'docs/architecture.md', 'src/main.js',
  'src/app', 'src/components', 'src/pages', 'src/modules/library', 'src/modules/reader',
  'src/modules/audio', 'src/modules/personalization', 'src/modules/user',
  'src/services', 'src/styles'
];
for (const item of required) if (!exists(item)) fail(`Em falta: ${item}`);

// 3. index.html referencia ficheiros que existem
const html = exists('index.html') ? fs.readFileSync(path.join(root, 'index.html'), 'utf8') : '';
for (const match of html.matchAll(/(?:src|href)="(\/[^"]+)"/g)) {
  const target = match[1].slice(1);
  if (!exists(target) && !exists('public', target)) fail(`index.html aponta para um ficheiro inexistente: ${match[1]}`);
}

// 3b. PWA: manifest e ícones
const manifestPath = path.join(root, 'public', 'manifest.webmanifest');
let manifest = {};
if (!exists('public', 'manifest.webmanifest')) fail('Em falta: public/manifest.webmanifest');
else {
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest.name) fail('manifest.webmanifest: falta o campo "name".');
    if (!manifest.display) fail('manifest.webmanifest: falta o campo "display".');
  } catch (error) {
    fail(`manifest.webmanifest inválido: ${error.message}`);
  }
}
const icons = [
  'public/icons/icon-192.png',
  'public/icons/icon-512.png',
  'public/icons/icon-maskable-512.png',
  'public/icons/apple-touch-icon.png'
];
for (const icon of icons) if (!exists(icon)) fail(`Em falta: ${icon}`);
if (!html.includes('manifest.webmanifest')) fail('index.html: falta a referência a manifest.webmanifest.');
if (!html.includes('apple-touch-icon')) fail('index.html: falta a referência a apple-touch-icon.');

// 4. Todos os imports relativos (JS e CSS) resolvem
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });
}
const sources = exists('src') ? walk(path.join(root, 'src')) : [];
let importCount = 0;
for (const file of sources) {
  const text = fs.readFileSync(file, 'utf8');
  let specs = [];
  if (file.endsWith('.js')) {
    specs = [...text.matchAll(/(?:import|export)\s+(?:[^'";]*?\s+from\s+)?['"]([^'"]+)['"]/g)].map((m) => m[1]);
    specs.push(...[...text.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]));
    if (/\.innerHTML\s*=|insertAdjacentHTML/.test(text)) fail(`${path.relative(root, file)}: evita innerHTML; usa h() de components/dom.js.`);
  } else if (file.endsWith('.css')) {
    specs = [...text.matchAll(/@import\s+(?:url\()?['"]([^'"]+)['"]/g)].map((m) => m[1]);
  }
  for (const spec of specs.filter((s) => s.startsWith('.'))) {
    importCount++;
    if (!fs.existsSync(path.resolve(path.dirname(file), spec))) fail(`${path.relative(root, file)}: import não resolve → ${spec}`);
  }
}

if (errors.length) {
  console.error(`✕ ${errors.length} problema(s) encontrado(s):`);
  for (const message of errors) console.error(`  - ${message}`);
  process.exit(1);
}
console.log(`✓ Projecto consistente: ${sources.length} ficheiros em src/, ${importCount} imports relativos resolvidos.`);
