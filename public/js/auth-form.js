(function () {
  'use strict';

  var eyeIconPath = 'M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Zm10-3a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z';
  var eyeOffIconPath = 'M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.2A10.7 10.7 0 0 1 12 5c6.4 0 10 7 10 7a15.4 15.4 0 0 1-3.1 3.9M6.2 6.2C3.5 8.1 2 12 2 12s3.6 7 10 7c1 0 2-.2 2.9-.5';

  function setTurnstileState(form, token, message) {
    var response = form.querySelector('input[name="cf-turnstile-response"]');
    var hasToken = typeof token === 'string' && token.trim().length > 0;
    var verified = hasToken && Boolean(response);
    if (response) response.value = verified ? token : '';
    form.dataset.turnstileVerified = String(verified);
    var button = form.querySelector('button[type="submit"]');
    if (button) button.disabled = !verified;
    var status = form.querySelector('[data-turnstile-status]');
    if (status) {
      var statusMessage = message || (verified ? '' : 'Please complete the security check.');
      status.textContent = statusMessage;
      status.hidden = !statusMessage;
    }
    return verified;
  }

  function getTurnstileForm() {
    return document.querySelector('form[data-turnstile-form]');
  }

  window.authTurnstileSuccess = function (token) {
    var form = getTurnstileForm();
    if (form) {
      var successMessage = form.hasAttribute('data-turnstile-hide-success-message')
        ? ''
        : 'Security check complete.';
      setTurnstileState(
        form,
        token,
        token ? successMessage : 'Please complete the security check.',
      );
    }
  };

  window.authTurnstileExpired = function () {
    var form = getTurnstileForm();
    if (form) setTurnstileState(form, '', 'Security check expired. Please try again.');
  };

  window.authTurnstileError = function () {
    var form = getTurnstileForm();
    if (form) setTurnstileState(form, '', 'Security check failed to load. Please try again.');
  };

  document.querySelectorAll('.auth-form').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (form.hasAttribute('data-turnstile-form')) {
        var response = form.querySelector('input[name="cf-turnstile-response"]');
        if (form.dataset.turnstileVerified !== 'true' || !response || !response.value) {
          event.preventDefault();
          return;
        }
      }

      var button = form.querySelector('button[type="submit"]');
      if (!button) return;
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      button.dataset.originalLabel = button.textContent;
      button.textContent = 'Please wait...';
    });
  });

  document.querySelectorAll('.button--google').forEach(function (button) {
    button.addEventListener('click', function () {
      button.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-disabled', 'true');
      button.textContent = 'Connecting to Google…';
    });
  });

  document.querySelectorAll('[data-password-toggle]').forEach(function (toggle) {
    var input = document.getElementById(toggle.getAttribute('aria-controls'));
    var iconPath = toggle.querySelector('[data-password-icon-path]');
    if (!input || !iconPath) return;

    toggle.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse') event.preventDefault();
    });

    toggle.addEventListener('click', function () {
      var isVisible = input.type === 'password';
      input.type = isVisible ? 'text' : 'password';
      toggle.setAttribute('aria-label', isVisible ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(isVisible));
      iconPath.setAttribute('d', isVisible ? eyeIconPath : eyeOffIconPath);
    });
  });
})();
