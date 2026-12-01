(function () {
  'use strict';

  var dialog = document.querySelector('[data-confirmation-dialog]');
  if (!dialog) {
    console.error('[confirmation] The shared confirmation dialog is missing.');
    return;
  }

  var context = dialog.querySelector('[data-confirmation-context]');
  var title = dialog.querySelector('[data-confirmation-title]');
  var message = dialog.querySelector('[data-confirmation-message]');
  var cancelButton = dialog.querySelector('[data-confirmation-cancel]');
  var acceptButton = dialog.querySelector('[data-confirmation-accept]');
  var currentResolver = null;
  var previousFocus = null;
  var isResolving = false;

  function closeConfirmation(confirmed) {
    if (!currentResolver || isResolving) return;
    isResolving = true;
    dialog.close(confirmed ? 'confirm' : 'cancel');
  }

  function showFormError(form, text) {
    var error = form.querySelector('[data-confirmation-error]');
    if (!error) {
      error = document.createElement('p');
      error.className = 'flash flash--error';
      error.setAttribute('role', 'alert');
      error.setAttribute('data-confirmation-error', '');
      form.appendChild(error);
    }
    error.textContent = text;
    window.OrbitAlertIcons.ensure(error, 'error');
  }

  dialog.addEventListener('close', function () {
    if (!currentResolver) {
      isResolving = false;
      return;
    }
    var resolve = currentResolver;
    currentResolver = null;
    isResolving = false;
    resolve(dialog.returnValue === 'confirm');
    if (previousFocus && previousFocus.isConnected && typeof previousFocus.focus === 'function') {
      previousFocus.focus();
    }
    previousFocus = null;
  });

  dialog.addEventListener('cancel', function (event) {
    event.preventDefault();
    closeConfirmation(false);
  });
  dialog.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeConfirmation(false);
  });
  dialog.addEventListener('click', function (event) {
    if (event.target === dialog) closeConfirmation(false);
  });
  cancelButton.addEventListener('click', function () {
    closeConfirmation(false);
  });
  acceptButton.addEventListener('click', function () {
    closeConfirmation(true);
  });

  window.OrbitConfirm = {
    confirm: function (options) {
      options = options || {};
      if (currentResolver || dialog.open) {
        return Promise.reject(new Error('A confirmation dialog is already open.'));
      }
      if (!title || !message || !cancelButton || !acceptButton) {
        return Promise.reject(new Error('The shared confirmation dialog is incomplete.'));
      }

      title.textContent = options.title || 'Are you sure?';
      message.textContent = options.message || 'Do you want to continue?';
      context.textContent = options.context || 'Confirm action';
      acceptButton.textContent = options.confirmLabel || 'Confirm';
      acceptButton.classList.remove('button--primary', 'button--danger', 'button--secondary');
      acceptButton.classList.add(options.variant === 'danger' ? 'button--danger' : 'button--primary');
      dialog.returnValue = 'cancel';
      previousFocus = document.activeElement;

      return new Promise(function (resolve, reject) {
        currentResolver = resolve;
        try {
          dialog.showModal();
          cancelButton.focus();
        } catch (error) {
          currentResolver = null;
          previousFocus = null;
          reject(error);
        }
      });
    },
  };

  document.addEventListener('submit', function (event) {
    var form = event.target.closest('form');
    if (!form || form.hasAttribute('data-admin-user-delete')) return;

    if (form.__confirmationApproved) {
      var approvedSubmitter = form.__confirmationApproved;
      if (event.submitter !== approvedSubmitter) {
        event.preventDefault();
        return;
      }
      form.__confirmationApproved = null;
      if (!event.defaultPrevented) form.setAttribute('aria-busy', 'true');
      return;
    }

    if (form.hasAttribute('data-confirming') || form.getAttribute('aria-busy') === 'true') {
      event.preventDefault();
      return;
    }

    var submitter = event.submitter || form.querySelector('button[type="submit"], input[type="submit"]');
    var source = submitter && submitter.hasAttribute('data-confirm-message') ? submitter : form;
    if (!source.hasAttribute('data-confirm-message')) return;
    event.preventDefault();
    form.setAttribute('data-confirming', 'true');

    window.OrbitConfirm.confirm({
      context: source.dataset.confirmContext,
      title: source.dataset.confirmTitle,
      message: source.dataset.confirmMessage,
      confirmLabel: source.dataset.confirmLabel,
      variant: source.dataset.confirmVariant,
    }).then(function (confirmed) {
      form.removeAttribute('data-confirming');
      if (!confirmed) return;
      form.__confirmationApproved = submitter;
      if (typeof form.requestSubmit !== 'function') {
        form.__confirmationApproved = null;
        console.error('[confirmation] This browser cannot safely resume a confirmed form submission.');
        showFormError(form, 'Your browser cannot safely continue this action. Please use a current browser and try again.');
        return;
      }
      form.requestSubmit(submitter || undefined);
    }).catch(function (error) {
      form.removeAttribute('data-confirming');
      console.error('[confirmation] Could not complete the confirmation flow:', error);
      showFormError(form, 'Could not open the confirmation dialog. Please try again.');
    });
  });
})();
