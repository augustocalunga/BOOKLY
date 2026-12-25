import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('test runner operacional e package.json válido', async () => {
  const raw = await readFile(new URL('../package.json', import.meta.url), 'utf8');
  const pkg = JSON.parse(raw);

  assert.equal(pkg.name, 'bookly');
  assert.equal(pkg.scripts.test, 'node --test');
  assert.equal(pkg.dependencies.fflate, '^0.8.4');
  assert.equal(pkg.dependencies['@noble/hashes'], '^2.5.1');
  assert.equal(pkg.devDependencies['fake-indexeddb'], '^6.2.9');
});
