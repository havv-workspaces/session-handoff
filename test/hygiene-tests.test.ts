import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { cleanupTemp, tmp, write } from './helpers.ts';

test('tmp() directories are removed by cleanupTemp(); foreign directories are never touched', () => {
  const a = tmp();
  const b = tmp();
  write(path.join(a, 'deep', 'file.txt'), 'x');
  const foreign = fs.mkdtempSync(path.join(os.tmpdir(), 'sh-test-foreign-'));
  try {
    assert.ok(fs.existsSync(a) && fs.existsSync(b));
    assert.deepEqual(cleanupTemp(), []);
    assert.equal(fs.existsSync(a), false);
    assert.equal(fs.existsSync(b), false);
    assert.equal(fs.existsSync(foreign), true, 'not created through tmp(), so not removed');
    assert.deepEqual(cleanupTemp(), []); // idempotent
  } finally {
    fs.rmSync(foreign, { recursive: true, force: true });
  }
});
