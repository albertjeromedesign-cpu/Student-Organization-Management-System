const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STUDENT_EMAIL_DOMAIN,
  normalizeEmail,
  isValidEmail,
  validateRegistrationData,
  sanitizeReturnUrl,
} = require('../utils/validation');
const { normalizePersonName } = require('../utils/name');

test('Student name normalization capitalizes words and normalizes whitespace', () => {
  const cases = [
    ['JUAN', 'Juan'],
    ['juan', 'Juan'],
    ['jUAN', 'Juan'],
    ['  MARIA   SANTOS  ', 'Maria Santos'],
    ['DELA CRUZ', 'Dela Cruz'],
    ['JUAN PEDRO DELA CRUZ', 'Juan Pedro Dela Cruz'],
    ['ANNE-MARIE', 'Anne-Marie'],
    ["o'NEIL", "O'Neil"],
  ];

  for (const [input, expected] of cases) {
    assert.equal(normalizePersonName(input), expected);
  }
});

test('registration validation normalizes names and keeps middle name optional', () => {
  const data = {
    firstName: '  jUAN   pEDRO ',
    middleName: '  ',
    lastName: ' dELA   cRUZ ',
    email: 'juan@cspc.edu.ph',
    studentId: '2024-00123',
    collegeDepartmentId: '6',
    password: 'ValidPassword2026!',
    confirmPassword: 'ValidPassword2026!',
  };
  const result = validateRegistrationData(data);

  assert.equal(result.isValid, true);
  assert.equal(result.values.firstName, 'Juan Pedro');
  assert.equal(result.values.middleName, '');
  assert.equal(result.values.lastName, 'Dela Cruz');
});

test('Email normalization and validation', async (t) => {
  await t.test('normalizes email by trimming and lowercasing', () => {
    assert.strictEqual(normalizeEmail('  Juan.DelaCruz@CSPC.edu.ph  '), 'juan.delacruz@cspc.edu.ph');
  });

  await t.test('validates proper email formats', () => {
    assert.strictEqual(isValidEmail('student@cspc.edu.ph'), true);
    assert.strictEqual(isValidEmail('student.first@domain.com'), true);
  });

  await t.test('rejects malformed email addresses', () => {
    assert.strictEqual(isValidEmail('not-an-email'), false);
    assert.strictEqual(isValidEmail('student@'), false);
    assert.strictEqual(isValidEmail('@domain.com'), false);
    assert.strictEqual(isValidEmail(''), false);
    assert.strictEqual(isValidEmail(null), false);
  });

  await t.test('registration can require the fixed CSPC student email domain', () => {
    const registration = {
      firstName: 'Juan',
      lastName: 'Dela Cruz',
      email: `juan@${STUDENT_EMAIL_DOMAIN}`,
      studentId: '2024-00123',
      collegeDepartmentId: '6',
      password: 'ValidPassword2026!',
      confirmPassword: 'ValidPassword2026!',
    };
    assert.equal(
      validateRegistrationData(registration, { emailDomain: STUDENT_EMAIL_DOMAIN }).isValid,
      true
    );
    for (const email of ['juan@cspc.edu.ph', 'juan@example.com']) {
      const result = validateRegistrationData(
        { ...registration, email },
        { emailDomain: STUDENT_EMAIL_DOMAIN }
      );
      assert.equal(result.isValid, false);
      assert.match(result.errors.email, /my\.cspc\.edu\.ph/);
    }
    const invalidPrefix = validateRegistrationData(
      { ...registration, email: 'juan' },
      { emailDomain: STUDENT_EMAIL_DOMAIN }
    );
    assert.equal(invalidPrefix.isValid, false);
    assert.match(invalidPrefix.errors.email, /valid email/);
  });
});

test('Open redirect prevention with sanitizeReturnUrl', async (t) => {
  await t.test('allows safe local relative paths', () => {
    assert.strictEqual(sanitizeReturnUrl('/student/profile'), '/student/profile');
    assert.strictEqual(sanitizeReturnUrl('/student/profile?tab=details'), '/student/profile?tab=details');
  });

  await t.test('blocks protocol-relative open redirect attacks', () => {
    assert.strictEqual(sanitizeReturnUrl('//attacker.com'), '/student/profile');
    assert.strictEqual(sanitizeReturnUrl('//attacker.com/evil'), '/student/profile');
  });

  await t.test('blocks backslash redirect evasion', () => {
    assert.strictEqual(sanitizeReturnUrl('/\\attacker.com'), '/student/profile');
  });

  await t.test('blocks external absolute URLs', () => {
    assert.strictEqual(sanitizeReturnUrl('https://evil.com'), '/student/profile');
    assert.strictEqual(sanitizeReturnUrl('javascript:alert(1)'), '/student/profile');
  });
});

test('Registration input validation', async (t) => {
  await t.test('validates correct registration inputs', () => {
    const validData = {
      firstName: 'Juan',
      middleName: 'Ramos',
      lastName: 'Dela Cruz',
      email: 'juan@cspc.edu.ph',
      studentId: '2024-00123',
      password: 'ValidPassword2026!',
      confirmPassword: 'ValidPassword2026!',
      collegeDepartmentId: '6',
    };
    const result = validateRegistrationData(validData);
    assert.strictEqual(result.isValid, true);
    assert.strictEqual(result.values.firstName, 'Juan');
    assert.strictEqual(result.values.email, 'juan@cspc.edu.ph');
    assert.strictEqual(result.values.studentId, '2024-00123');
    assert.strictEqual(result.values.collegeDepartmentId, '6');
  });

  await t.test('rejects a missing or whitespace-only Student ID and trims valid values', () => {
    const data = {
      firstName: 'Juan',
      lastName: 'Dela Cruz',
      email: 'juan@cspc.edu.ph',
      password: 'ValidPassword2026!',
      confirmPassword: 'ValidPassword2026!',
      collegeDepartmentId: '6',
    };

    for (const studentId of [undefined, '', '   \t ']) {
      const result = validateRegistrationData({ ...data, studentId });
      assert.equal(result.isValid, false);
      assert.equal(result.errors.studentId, 'Student ID is required.');
    }

    const valid = validateRegistrationData({ ...data, studentId: ' 2024-00123 ' });
    assert.equal(valid.isValid, true);
    assert.equal(valid.values.studentId, '2024-00123');

    const tooLong = validateRegistrationData({ ...data, studentId: 'x'.repeat(51) });
    assert.equal(tooLong.errors.studentId, 'Student ID cannot exceed 50 characters.');
  });

  await t.test('rejects a missing or malformed College Department selection', () => {
    const data = {
      firstName: 'Juan',
      lastName: 'Dela Cruz',
      email: 'juan@cspc.edu.ph',
      password: 'ValidPassword2026!',
      confirmPassword: 'ValidPassword2026!',
    };
    assert.match(validateRegistrationData(data).errors.collegeDepartmentId, /required/);
    assert.match(validateRegistrationData({ ...data, collegeDepartmentId: '6x' }).errors.collegeDepartmentId, /valid/);
  });

  await t.test('rejects mismatched password and confirmation', () => {
    const data = {
      firstName: 'Juan',
      lastName: 'Dela Cruz',
      email: 'juan@cspc.edu.ph',
      password: 'ValidPassword2026!',
      confirmPassword: 'DifferentPassword2026!',
    };
    const result = validateRegistrationData(data);
    assert.strictEqual(result.isValid, false);
    assert.match(result.errors.confirmPassword, /do not match/);
  });

  await t.test('rejects missing required first or last name', () => {
    const data = {
      firstName: '',
      lastName: '',
      email: 'juan@cspc.edu.ph',
      password: 'ValidPassword2026!',
      confirmPassword: 'ValidPassword2026!',
    };
    const result = validateRegistrationData(data);
    assert.strictEqual(result.isValid, false);
    assert.ok(result.errors.firstName);
    assert.ok(result.errors.lastName);
  });
});
