(function () {
  'use strict';

  document.addEventListener('submit', async function (event) {
    var form = event.target.closest('form[data-admin-user-delete]');
    if (!form) return;

    event.preventDefault();
    if (form.getAttribute('aria-busy') === 'true' || form.hasAttribute('data-delete-confirming')) return;
    var userName = form.dataset.userName || 'this user';
    form.setAttribute('data-delete-confirming', 'true');

    var confirmed;
    try {
      if (!window.OrbitConfirm || typeof window.OrbitConfirm.confirm !== 'function') {
        throw new Error('The shared confirmation dialog is unavailable.');
      }
      confirmed = await window.OrbitConfirm.confirm({
        context: form.dataset.confirmContext || 'Delete user',
        title: form.dataset.confirmTitle || 'Delete this user account?',
        message: form.dataset.confirmMessage || 'Delete ' + userName + '? This action may be irreversible.',
        confirmLabel: form.dataset.confirmLabel || 'Delete user',
        variant: form.dataset.confirmVariant || 'danger',
      });
    } catch (error) {
      console.error('[admin] Could not open user deletion confirmation:', error);
      form.removeAttribute('data-delete-confirming');
      var confirmationError = form.querySelector('.admin-user-delete-feedback');
      if (confirmationError) {
        confirmationError.hidden = false;
        confirmationError.classList.add('flash', 'flash--error');
        confirmationError.setAttribute('role', 'alert');
        confirmationError.textContent = 'Could not open the confirmation dialog. Please try again.';
        window.OrbitAlertIcons.ensure(confirmationError, 'error');
      }
      return;
    }
    form.removeAttribute('data-delete-confirming');
    if (!confirmed) return;

    var button = form.querySelector('button[type="submit"]');
    var feedback = form.querySelector('[data-user-delete-feedback], .admin-user-delete-feedback');
    if (button) {
      button.disabled = true;
      button.dataset.originalLabel = button.textContent;
      button.textContent = 'Deleting...';
    }
    form.setAttribute('aria-busy', 'true');
    if (feedback) {
      feedback.hidden = false;
      feedback.className = 'admin-user-delete-feedback admin-user-delete-feedback--loading';
      feedback.setAttribute('role', 'status');
      feedback.textContent = 'Deleting user...';
    }

    fetch(form.action, {
      method: 'POST',
      body: new URLSearchParams(new FormData(form)),
      credentials: 'same-origin',
      headers: {
        Accept: 'application/json',
        'X-Requested-With': 'XMLHttpRequest',
        'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      },
    })
      .then(function (response) {
        return response.text().then(function (body) {
          var data;
          try {
            data = JSON.parse(body);
          } catch (error) {
            throw new Error('The server could not complete user deletion. Please contact the administrator if this continues.');
          }
          if (!response.ok || !data.success) {
            throw new Error(data.message || 'User deletion failed. Please try again.');
          }
          return data;
        });
      })
      .then(function (data) {
        window.location.assign(data.redirectUrl || '/admin/users');
      })
      .catch(function (error) {
        console.error('[admin] User deletion failed:', error);
        if (feedback) {
          feedback.classList.add('flash', 'flash--error');
          feedback.hidden = false;
          feedback.setAttribute('role', 'alert');
          feedback.textContent = error.message || 'User deletion failed. Please try again.';
          window.OrbitAlertIcons.ensure(feedback, 'error');
        }
        if (button) {
          button.disabled = false;
          button.textContent = button.dataset.originalLabel || 'Delete';
        }
        form.removeAttribute('aria-busy');
      });
  });
})();
