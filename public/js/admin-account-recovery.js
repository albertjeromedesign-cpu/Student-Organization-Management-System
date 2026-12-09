(function () {
  'use strict';

  document.querySelectorAll('[data-recovery-page-size-form]').forEach((form) => {
    const select = form.querySelector('select[name="pageSize"]');
    if (!select) return;
    select.addEventListener('change', () => form.requestSubmit());
  });

  function showCopyFeedback(message, isError) {
    const container = document.querySelector('[data-recovery-copy-feedback]');
    if (!container) return;
    container.replaceChildren();

    const toast = document.createElement('div');
    toast.className = `flash ${isError ? 'flash--error' : 'flash--success'} account-recovery__copy-toast`;
    toast.setAttribute('role', isError ? 'alert' : 'status');
    toast.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    toast.setAttribute('data-dismissible-alert', '');

    const text = document.createElement('span');
    text.className = 'flash__message';
    text.textContent = message;
    toast.append(text);
    container.append(toast);
    window.OrbitAlerts?.enhance(toast);
  }

  async function copyReference(value) {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }

    const field = document.createElement('textarea');
    field.value = value;
    field.setAttribute('readonly', '');
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    let copied = false;
    try {
      field.select();
      copied = document.execCommand('copy');
    } finally {
      field.remove();
    }
    if (!copied) throw new Error('Clipboard copy was not permitted.');
  }

  document.addEventListener('click', async (event) => {
    const button = event.target?.closest?.('[data-copy-recovery-reference]');
    if (!button) return;
    const reference = button.getAttribute('data-copy-recovery-reference');
    if (!reference) {
      showCopyFeedback('The recovery reference could not be copied.', true);
      return;
    }

    try {
      await copyReference(reference);
      showCopyFeedback('Recovery reference copied.', false);
    } catch (error) {
      showCopyFeedback('Could not copy the recovery reference. Please select and copy it manually.', true);
    }
  });

  document.querySelectorAll('[data-recovery-identity-confirmation]').forEach((checkbox) => {
    const form = checkbox.form;
    const submit = form?.querySelector('[data-recovery-approve-submit]');
    if (!submit) return;
    submit.disabled = !checkbox.checked;
    checkbox.addEventListener('change', () => {
      submit.disabled = !checkbox.checked;
    });
  });
})();
