(function () {
  'use strict';

  function showError(form, message) {
    var error = form.querySelector('[data-membership-accept-error]');
    if (!error) {
      error = document.createElement('p');
      error.className = 'flash flash--error';
      error.setAttribute('role', 'alert');
      error.setAttribute('data-membership-accept-error', '');
      form.appendChild(error);
    }
    error.textContent = message;
  }

  function clearError(form) {
    var error = form.querySelector('[data-membership-accept-error]');
    if (error) error.remove();
  }

  function userFacingError(message) {
    var error = new Error(message);
    error.userFacing = true;
    return error;
  }

  async function submitAcceptance(dialog, form, select, confirmButton, cancelButton) {
    var originalLabel = confirmButton.textContent;
    form.setAttribute('aria-busy', 'true');
    confirmButton.disabled = true;
    confirmButton.textContent = 'Accepting...';
    cancelButton.disabled = true;
    clearError(form);

    try {
      var response = await fetch(form.action, {
        method: form.method || 'POST',
        body: new URLSearchParams(new FormData(form)),
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest',
        },
      });

      var payload;
      try {
        payload = await response.json();
      } catch (_error) {
        throw userFacingError('The server returned an unexpected response. Please try again.');
      }

      if (!response.ok) {
        throw userFacingError(
          typeof payload.message === 'string'
            ? payload.message
            : 'Acceptance could not be completed. Please try again.'
        );
      }
      if (payload.success !== true || typeof payload.redirectUrl !== 'string') {
        throw userFacingError('The server returned an unexpected response. Please try again.');
      }

      var destination = new URL(payload.redirectUrl, window.location.origin);
      if (
        destination.origin !== window.location.origin
        || !destination.pathname.startsWith('/organizations/')
      ) {
        throw userFacingError('The server returned an invalid destination. Please refresh and try again.');
      }

      dialog.close();
      window.location.assign(destination.href);
    } catch (error) {
      showError(
        form,
        error && error.userFacing
          ? error.message
          : error && error.name === 'TypeError'
            ? 'Could not reach the server. Check your connection and try again.'
            : 'Could not complete acceptance. Please try again.'
      );
    } finally {
      form.removeAttribute('aria-busy');
      confirmButton.textContent = originalLabel;
      confirmButton.disabled = !select.value;
      cancelButton.disabled = false;
    }
  }

  document.querySelectorAll('[data-open-accept-dialog]').forEach(function (button) {
    button.addEventListener('click', function () {
      var applicationId = button.getAttribute('data-open-accept-dialog');
      var dialog = document.querySelector('[data-membership-accept-dialog="' + applicationId + '"]');
      if (!dialog) return;
      var select = dialog.querySelector('select[name="positionId"]');
      var confirmButton = dialog.querySelector('[data-membership-accept-confirm]');
      var form = dialog.querySelector('[data-membership-accept-form]');
      if (select && confirmButton) confirmButton.disabled = !select.value;
      if (form) clearError(form);
      dialog.showModal();
    });
  });

  document.querySelectorAll('[data-membership-accept-dialog]').forEach(function (dialog) {
    var select = dialog.querySelector('select[name="positionId"]');
    var confirmButton = dialog.querySelector('[data-membership-accept-confirm]');
    var cancelButton = dialog.querySelector('[data-membership-accept-cancel]');
    var form = dialog.querySelector('[data-membership-accept-form]');

    if (select && confirmButton) {
      select.addEventListener('change', function () {
        confirmButton.disabled = !select.value || form.getAttribute('aria-busy') === 'true';
      });
    }
    if (cancelButton) {
      cancelButton.addEventListener('click', function () {
        dialog.close();
      });
    }
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog && (!form || form.getAttribute('aria-busy') !== 'true')) {
        dialog.close();
      }
    });
    dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      if (!form || form.getAttribute('aria-busy') !== 'true') dialog.close();
    });

    if (!form || !select || !confirmButton || !cancelButton) return;
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      if (form.getAttribute('aria-busy') === 'true' || !select.value) return;

      var applicationId = dialog.getAttribute('data-membership-accept-dialog');
      var sourceForm = document.querySelector(
        '[data-membership-rejection-form] button[data-open-accept-dialog="' + applicationId + '"]'
      );
      var noteInput = form.querySelector('[name="reviewNote"]');
      var sourceContainer = sourceForm ? sourceForm.closest('[data-membership-rejection-form]') : null;
      var sourceNote = sourceContainer ? sourceContainer.querySelector('[name="reviewNote"]') : null;
      if (noteInput) noteInput.value = sourceNote ? sourceNote.value : '';

      return submitAcceptance(dialog, form, select, confirmButton, cancelButton);
    });
  });
})();
