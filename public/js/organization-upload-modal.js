(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    document.querySelectorAll('[data-organization-upload-dialog]').forEach(function (dialog) {
      var triggers = document.querySelectorAll(
        '[data-open-organization-upload][aria-controls="' + dialog.id + '"]'
      );
      var form = dialog.querySelector('[data-organization-upload-form]');

      triggers.forEach(function (trigger) {
        trigger.addEventListener('click', function () {
          if (!dialog.open) dialog.showModal();
        });
      });

      dialog.querySelectorAll('[data-close-organization-upload]').forEach(function (button) {
        button.addEventListener('click', function () {
          dialog.close();
        });
      });

      dialog.addEventListener('click', function (event) {
        if (event.target === dialog) dialog.close();
      });

      var fileInput = dialog.querySelector('[data-organization-upload-file]');
      var filename = dialog.querySelector('[data-organization-upload-filename]');
      if (fileInput && filename) {
        fileInput.addEventListener('change', function () {
          filename.textContent = fileInput.files && fileInput.files.length
            ? fileInput.files[0].name
            : 'No file selected.';
        });
      }

      if (form) {
        form.addEventListener('submit', function () {
          var submitButton = form.querySelector('[data-organization-upload-submit]');
          var status = form.querySelector('[data-organization-upload-status]');
          form.setAttribute('aria-busy', 'true');
          if (status) status.textContent = 'Uploading...';
          if (submitButton) {
            submitButton.disabled = true;
            submitButton.textContent = 'Uploading...';
          }
        });
      }

      if (dialog.dataset.openOnLoad === 'true') dialog.showModal();
    });
  });
}());
