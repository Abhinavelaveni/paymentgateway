import test from 'node:test';
import assert from 'node:assert/strict';
import { getEncryptionMasterKey } from '../secrets.js';

test('master key accepts 64-hex and base64 (Render generateValue) forms', () => {
  const bytes = Buffer.alloc(32, 0xfb);
  for (const form of [bytes.toString('hex'), bytes.toString('base64')]) {
    process.env.ENCRYPTION_MASTER_KEY = form;
    assert.equal(getEncryptionMasterKey(), bytes.toString('hex'));
  }
});
