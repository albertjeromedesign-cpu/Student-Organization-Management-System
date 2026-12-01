document.addEventListener('DOMContentLoaded', () => {
  const form = document.querySelector('[data-organization-events-search]');
  if (!form) return;

  let submitTimer = null;
  const submitForm = () => {
    submitTimer = null;
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  };
  const scheduleSubmit = (delay) => {
    window.clearTimeout(submitTimer);
    submitTimer = window.setTimeout(submitForm, delay);
  };

  form.querySelector('[data-live-search-input]')?.addEventListener('input', () => {
    scheduleSubmit(300);
  });
  form.addEventListener('change', (event) => {
    if (event.target.matches('[data-live-search-filter], [data-live-search-sort]')) {
      scheduleSubmit(0);
    }
  });
  form.addEventListener('click', (event) => {
    if (event.target.closest('[data-live-search-reset]')) {
      window.setTimeout(() => scheduleSubmit(0), 0);
    }
  });
});
