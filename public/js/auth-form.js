(function () {
  'use strict';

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

  document.querySelectorAll('[data-email-prefix]').forEach(function (prefixInput) {
    var form = prefixInput.closest('form');
    var completeEmail = form && form.querySelector('[data-complete-email]');
    if (!completeEmail) return;

    function syncCompleteEmail() {
      var prefix = prefixInput.value.trim();
      completeEmail.value = prefix
        ? prefix + '@' + prefixInput.dataset.emailDomain
        : '';
    }

    prefixInput.addEventListener('input', syncCompleteEmail);
    prefixInput.addEventListener('change', syncCompleteEmail);
    form.addEventListener('submit', syncCompleteEmail);
    syncCompleteEmail();
  });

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
    var icon = toggle.querySelector('[data-password-icon]');
    if (!input || !icon) return;

    toggle.addEventListener('pointerdown', function (event) {
      if (event.pointerType === 'mouse') event.preventDefault();
    });

    toggle.addEventListener('click', function () {
      var isVisible = input.type === 'password';
      input.type = isVisible ? 'text' : 'password';
      toggle.setAttribute('aria-label', isVisible ? 'Hide password' : 'Show password');
      toggle.setAttribute('aria-pressed', String(isVisible));
      window.OrbitLucideIcons.replace(icon, isVisible ? 'eye' : 'eye-off');
    });
  });
})();
