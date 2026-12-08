(function () {
  'use strict';

  document.querySelectorAll('[data-open-accept-dialog]').forEach(function (button) {
    button.addEventListener('click', function () {
      var applicationId = button.getAttribute('data-open-accept-dialog');
      var dialog = document.querySelector('[data-membership-accept-dialog="' + applicationId + '"]');
      if (!dialog) return;
      var select = dialog.querySelector('select[name="positionId"]');
      var confirmButton = dialog.querySelector('[data-membership-accept-confirm]');
      if (select && confirmButton) confirmButton.disabled = !select.value;
      dialog.showModal();
    });
  });

  document.querySelectorAll('[data-membership-accept-dialog]').forEach(function (dialog) {
    var select = dialog.querySelector('select[name="positionId"]');
    var confirmButton = dialog.querySelector('[data-membership-accept-confirm]');
    var cancelButton = dialog.querySelector('[data-membership-accept-cancel]');
    var form = dialog.querySelector('[data-membership-accept-form]');
    var applicationId = dialog.getAttribute('data-membership-accept-dialog');

    if (select && confirmButton) {
      select.addEventListener('change', function () {
        confirmButton.disabled = !select.value;
      });
    }
    if (cancelButton) {
      cancelButton.addEventListener('click', function () {
        dialog.close();
      });
    }
    dialog.addEventListener('click', function (event) {
      if (event.target === dialog) dialog.close();
    });
    dialog.addEventListener('cancel', function (event) {
      event.preventDefault();
      dialog.close();
    });

    if (!form) return;
    form.addEventListener('submit', function (event) {
      if (form.getAttribute('aria-busy') === 'true') {
        event.preventDefault();
        return;
      }
      if (!select || !select.value) {
        event.preventDefault();
        return;
      }
      var sourceForm = document.querySelector(
        '[data-membership-rejection-form] button[data-open-accept-dialog="' + applicationId + '"]'
      );
      var noteInput = form.querySelector('[name="reviewNote"]');
      var sourceContainer = sourceForm ? sourceForm.closest('[data-membership-rejection-form]') : null;
      var sourceNote = sourceContainer ? sourceContainer.querySelector('[name="reviewNote"]') : null;
      if (noteInput) noteInput.value = sourceNote ? sourceNote.value : '';

      form.setAttribute('aria-busy', 'true');
      confirmButton.disabled = true;
      confirmButton.textContent = 'Accepting...';
    });
  });
})();
