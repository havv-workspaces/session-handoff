import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import { DEFAULTS, validateConfig } from '../scripts/lib/config.ts';

const schema = JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, '..', 'schema', 'session-handoff.config.schema.json'), 'utf8'));
const ajv = new Ajv2020.default({ strict: false });
const validate = ajv.compile(schema);

// [key, value, valid]
const CASES: [string, unknown, boolean][] = [
  ['mode', 'off', true], ['mode', 'remind', true], ['mode', 'auto', true], ['mode', 'bogus', false], ['mode', 1, false],
  ['remindAt', 50, true], ['remindAt', 100, true], ['remindAt', 0.5, true], ['remindAt', 0, false], ['remindAt', 101, false], ['remindAt', '70', false], ['remindAt', -1, false],
  ['autoAt', 85, true], ['autoAt', 100, true], ['autoAt', 0, false], ['autoAt', 150, false], ['autoAt', null, false],
  ['contextWindow', 200000, true], ['contextWindow', 1000, true], ['contextWindow', 999, false], ['contextWindow', '1000000', false],
  ['contextWindow', { default: 1000000, haiku: 200000 }, true], ['contextWindow', {}, false], ['contextWindow', { a: 5 }, false], ['contextWindow', { a: 'x' }, false], ['contextWindow', [1000], false],
  ['maxChain', 1, true], ['maxChain', 20, true], ['maxChain', 0, false], ['maxChain', 21, false], ['maxChain', 2.5, false], ['maxChain', '3', false],
  ['continue', true, true], ['continue', false, true], ['continue', 'yes', false], ['continue', 1, false],
  ['continueMode', 'headless', true], ['continueMode', 'terminal', true], ['continueMode', 'window', false], ['continueMode', true, false],
  ['archiveAfterDays', 1, true], ['archiveAfterDays', 3650, true], ['archiveAfterDays', 0, false], ['archiveAfterDays', 3651, false], ['archiveAfterDays', 2.5, false], ['archiveAfterDays', '30', false],
  ['maxHandoffTokens', 500, true], ['maxHandoffTokens', 50000, true], ['maxHandoffTokens', 499, false], ['maxHandoffTokens', 50001, false], ['maxHandoffTokens', 1000.5, false], ['maxHandoffTokens', null, false],
  ['handoffDir', 'docs/handoff', true], ['handoffDir', '~/.claude/session-handoff', true], ['handoffDir', '~', true], ['handoffDir', 'C:\\data\\handoff\\x', true], ['handoffDir', '/opt/data/handoff', true],
  ['handoffDir', '', false], ['handoffDir', '   ', false], ['handoffDir', '../evil', false], ['handoffDir', 'a/../b', false], ['handoffDir', 'a\\..\\b', false], ['handoffDir', '~/..', false], ['handoffDir', 5, false], ['handoffDir', 'a..b/c', true],
  ['perSubmodule', true, true], ['perSubmodule', false, true], ['perSubmodule', 'true', false],
  ['gitnexusIndex', 'off', true], ['gitnexusIndex', 'auto', true], ['gitnexusIndex', 'on', false],
  ['language', 'auto', true], ['language', 'vi', true], ['language', 'en', true], ['language', 'fr', false],
];

test('schema and validateConfig agree on every key/value case', () => {
  for (const [key, value, valid] of CASES) {
    const doc = { [key]: value };
    assert.equal(validate(doc), valid, `schema: ${JSON.stringify(doc)}`);
    const r = validateConfig(doc, 't');
    assert.equal(r.warnings.length === 0, valid, `validator: ${JSON.stringify(doc)} -> ${r.warnings.join('|')}`);
    assert.equal(key in r.value, valid, `value kept only when valid: ${JSON.stringify(doc)}`);
  }
});

test('schema covers exactly the keys of DEFAULTS, with matching defaults', () => {
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(DEFAULTS).sort());
  for (const [k, def] of Object.entries(DEFAULTS)) assert.deepEqual(schema.properties[k].default, def, k);
  assert.equal(schema.additionalProperties, true);
});

test('unknown keys are allowed by schema and ignored by the reader', () => {
  const doc = { mode: 'auto', futureKey: { x: 1 } };
  assert.equal(validate(doc), true);
  const r = validateConfig(doc, 't');
  assert.equal('futureKey' in r.value, false);
  assert.equal(r.value.mode, 'auto');
});

test('schema examples are valid; non-object documents are invalid for both', () => {
  for (const ex of schema.examples) {
    assert.equal(validate(ex), true, JSON.stringify(ex));
    assert.deepEqual(validateConfig(ex, 't').warnings.filter((w: string) => !/unknown key/.test(w)), []);
  }
  for (const bad of [[], 'x', 3, null]) {
    assert.equal(validate(bad), false);
    assert.equal(validateConfig(bad, 't').warnings.length, 1);
  }
});

test('invalid examples are rejected by both', () => {
  const invalid = [{ mode: 'x' }, { remindAt: 0 }, { maxChain: 99 }, { handoffDir: '../x' }, { contextWindow: {} }];
  for (const doc of invalid) {
    assert.equal(validate(doc), false, JSON.stringify(doc));
    assert.ok(validateConfig(doc, 't').warnings.length > 0);
  }
});

test('validator-only rules: system dirs rejected, normalization', () => {
  for (const d of ['/etc/handoff', '/usr', '/', 'C:\\Windows\\x', 'C:/', '/home']) assert.ok(validateConfig({ handoffDir: d }, 't').warnings.length > 0, d);
  assert.equal(validateConfig({ handoffDir: ' ./docs\\handoff/ ' }, 't').value.handoffDir, 'docs/handoff');
  assert.equal(validateConfig({ handoffDir: '/opt/data/h/' }, 't').value.handoffDir, '/opt/data/h');
});
