const test = require('node:test');
const assert = require('node:assert/strict');
const {
  validatePasswordPolicy,
  hashPassword,
  verifyPassword,
} = require('../utils/password');

test('Password policy validation', async (t) => {
  await t.test('rejects passwords shorter than 8 characters', () => {
    const result = validatePasswordPolicy('Short1!');
    assert.strictEqual(result.isValid, false);
    assert.match(result.message, /at least 8 characters/);
  });

  await t.test('rejects passwords without numbers', () => {
    const result = validatePasswordPolicy('NoNumbersHere');
    assert.strictEqual(result.isValid, false);
    assert.match(result.message, /at least one letter and at least one number/);
  });

  await t.test('rejects passwords without letters', () => {
    const result = validatePasswordPolicy('1234567890');
    assert.strictEqual(result.isValid, false);
    assert.match(result.message, /at least one letter and at least one number/);
  });

  await t.test('rejects passwords exceeding 128 characters', () => {
    const longPassword = 'A1' + 'a'.repeat(130);
    const result = validatePasswordPolicy(longPassword);
    assert.strictEqual(result.isValid, false);
    assert.match(result.message, /cannot exceed 128 characters/);
  });

  await t.test('accepts valid passwords with letters and numbers', () => {
    const result = validatePasswordPolicy('StudentSecret2026!');
    assert.strictEqual(result.isValid, true);
  });
});

test('Password hashing and verification with bcrypt', async (t) => {
  const plain = 'StrongPass2026!';
  const hash = await hashPassword(plain);

  await t.test('generates a valid bcrypt hash', () => {
    assert.ok(hash.startsWith('$2'));
    assert.notStrictEqual(hash, plain);
  });

  await t.test('verifies correct password against hash', async () => {
    const isMatch = await verifyPassword(plain, hash);
    assert.strictEqual(isMatch, true);
  });

  await t.test('rejects incorrect password against hash', async () => {
    const isMatch = await verifyPassword('WrongPassword123', hash);
    assert.strictEqual(isMatch, false);
  });

  await t.test('handles empty or null password safely', async () => {
    assert.strictEqual(await verifyPassword('', hash), false);
    assert.strictEqual(await verifyPassword(null, hash), false);
  });
});

