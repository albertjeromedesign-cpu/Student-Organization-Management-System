(function () {
  'use strict';

  var form = document.querySelector('[data-password-reset]');
  if (!form) return;

  var password = form.querySelector('#reset-new-password');
  var confirmation = form.querySelector('#reset-confirm-password');
  var requirements = form.querySelector('[data-password-requirements]');
  var matchError = form.querySelector('[data-password-match-error]');
  if (!password || !confirmation || !requirements) return;

  var minLength = Number(requirements.dataset.minLength);
  var maxLength = Number(requirements.dataset.maxLength);

  function updateRequirements() {
    var value = password.value;
    var satisfied = {
      'min-length': value.length >= minLength,
      'max-length': value.length <= maxLength,
      letter: /[a-zA-Z]/.test(value),
      digit: /[0-9]/.test(value),
    };

    requirements.querySelectorAll('[data-password-rule]').forEach(function (item) {
      var isSatisfied = satisfied[item.dataset.passwordRule];
      item.dataset.met = String(isSatisfied);
      var status = item.querySelector('[data-password-rule-status]');
      if (status) status.textContent = isSatisfied ? '✓' : '○';
    });
  }

  function updatePasswordMatch() {
    var passwordsEntered = Boolean(password.value && confirmation.value);
    var passwordsMatch = password.value === confirmation.value;
    confirmation.setCustomValidity(
      passwordsEntered && !passwordsMatch ? 'The new password and confirmation do not match.' : ''
    );
    if (matchError) {
      matchError.hidden = !passwordsEntered || passwordsMatch;
      if (!matchError.hidden) {
        matchError.textContent = 'The new password and confirmation do not match.';
      }
    }
  }

  password.addEventListener('input', function () {
    updateRequirements();
    updatePasswordMatch();
  });
  confirmation.addEventListener('input', updatePasswordMatch);
  updateRequirements();
  updatePasswordMatch();
})();
