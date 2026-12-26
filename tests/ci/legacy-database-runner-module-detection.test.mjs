import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isCommonJsSource } from '../release/legacy-database-runner.mjs';

test('an ESM database port using createRequire stays in ESM mode', () => {
  const source = readFileSync(
    new URL('../database/reverse_invoice_payment_command.test.js', import.meta.url),
    'utf8',
  );

  assert.match(source, /^import EPkg from 'embedded-postgres';/m);
  assert.match(source, /require\(LIVE_SHAPE_MODULE\)/);
  assert.equal(isCommonJsSource(source), false);
});

test('a CommonJS database port is copied to a .cjs runner', () => {
  assert.equal(isCommonJsSource("const fs = require('node:fs');"), true);
});

test('dynamic import does not make a CommonJS port an ESM source', () => {
  assert.equal(isCommonJsSource("const fs = require('node:fs'); const load = () => import('node:fs');"), true);
});
