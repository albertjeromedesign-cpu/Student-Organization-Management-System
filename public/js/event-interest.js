document.addEventListener('submit', (event) => {
  const form = event.target.closest('[data-event-interest-form]');
  if (!form) return;

  const button = form.querySelector('button[type="submit"]');
  if (!button || button.disabled) {
    event.preventDefault();
    return;
  }

  button.disabled = true;
  button.textContent = 'Saving...';
});
