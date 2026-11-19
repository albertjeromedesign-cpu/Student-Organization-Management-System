(function () {
  'use strict';

  document.addEventListener('change', function (event) {
    const filter = event.target.closest('[data-calendar-filter]');
    if (!filter) return;

    const form = filter.closest('[data-calendar-auto-submit]');
    if (!form) return;

    if (typeof form.requestSubmit === 'function') {
      form.requestSubmit();
    } else {
      form.submit();
    }
  });
})();
