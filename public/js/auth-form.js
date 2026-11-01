(function () {
  'use strict';

  document.querySelectorAll('.auth-form').forEach(function (form) {
    form.addEventListener('submit', function () {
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
})();
