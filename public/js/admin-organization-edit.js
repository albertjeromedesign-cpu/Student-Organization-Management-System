document.addEventListener('DOMContentLoaded', () => {
  const dialog = document.querySelector('[data-organization-edit-dialog]');
  const form = dialog?.querySelector('[data-organization-edit-form]');
  if (!dialog || !form) return;

  const nameInput = form.querySelector('[name="name"]');
  const descriptionInput = form.querySelector('[name="description"]');
  const statusInput = form.querySelector('[name="status"]');
  const eligibilityInput = form.querySelector('[data-join-eligibility]');
  const departmentInput = form.querySelector('[data-join-department]');
  const submitButton = form.querySelector('[data-organization-edit-submit]');
  const errorMessage = form.querySelector('[data-organization-edit-error]');
  const dismissButtons = Array.from(form.querySelectorAll('[data-organization-edit-dismiss]'));
  const formControls = Array.from(form.querySelectorAll('input:not([type="hidden"]), textarea, select, button'));
  let activeTrigger = null;

  function setError(message = '') {
    errorMessage.textContent = message;
    errorMessage.hidden = !message;
  }

  function syncEligibility() {
    eligibilityInput.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function closeDialog() {
    if (form.dataset.submitting === 'true') return;
    dialog.close();
  }

  function openDialog(button) {
    activeTrigger = button;
    form.action = `/admin/organizations/${encodeURIComponent(button.dataset.organizationId)}/update`;
    nameInput.value = button.dataset.organizationName || '';
    descriptionInput.value = button.dataset.organizationDescription || '';
    statusInput.value = button.dataset.organizationStatus || 'pending';
    eligibilityInput.value = button.dataset.organizationJoinEligibility || 'all_students';
    departmentInput.value = button.dataset.organizationJoinDepartmentId || '';
    syncEligibility();
    setError();
    dialog.showModal();
    nameInput.focus();
  }

  function updateOrganizationRow(organization) {
    const row = activeTrigger?.closest('[data-organization-row]');
    if (!row) {
      console.error('[organization-edit] The updated organization row is unavailable.');
      return;
    }

    row.querySelector('[data-organization-name-cell]').textContent = organization.name;
    const statusBadge = row.querySelector('[data-organization-status]');
    statusBadge.textContent = organization.status;
    statusBadge.className = `status-badge status-badge--${organization.status}`;

    activeTrigger.dataset.organizationName = organization.name;
    activeTrigger.dataset.organizationDescription = organization.description;
    activeTrigger.dataset.organizationStatus = organization.status;
    activeTrigger.dataset.organizationJoinEligibility = organization.joinEligibility;
    activeTrigger.dataset.organizationJoinDepartmentId = organization.joinDepartmentId || '';

    let workspaceAction = row.querySelector('[data-organization-workspace-action]');
    if (organization.status === 'active' && !workspaceAction) {
      workspaceAction = document.createElement('a');
      workspaceAction.className = 'button button--secondary button--small';
      workspaceAction.href = `/organizations/${organization.id}/workspace`;
      workspaceAction.dataset.organizationWorkspaceAction = '';
      workspaceAction.textContent = 'Open Workspace';
      row.querySelector('a[href$="/members"]').after(workspaceAction);
    } else if (organization.status !== 'active' && workspaceAction) {
      workspaceAction.remove();
    }

    const deleteForm = row.querySelector('[data-organization-delete-form]');
    if (deleteForm) {
      deleteForm.dataset.confirmMessage = `Delete “${organization.name}” and its organization record and memberships? This cannot be undone.`;
    }
  }

  document.querySelectorAll('[data-edit-organization]').forEach((button) => {
    button.addEventListener('click', () => openDialog(button));
  });

  dismissButtons.forEach((button) => {
    button.addEventListener('click', closeDialog);
  });

  dialog.addEventListener('cancel', (event) => {
    if (form.dataset.submitting === 'true') event.preventDefault();
  });

  dialog.addEventListener('close', () => {
    if (form.dataset.submitting === 'true') return;
    form.reset();
    setError();
    syncEligibility();
    activeTrigger = null;
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (form.dataset.submitting === 'true') return;

    setError();
    const body = new URLSearchParams(new FormData(form));
    form.dataset.submitting = 'true';
    form.setAttribute('aria-busy', 'true');
    formControls.forEach((control) => {
      control.disabled = true;
    });

    try {
      const response = await fetch(form.action, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body,
      });
      const responseText = await response.text();
      let result;
      try {
        result = JSON.parse(responseText);
      } catch {
        throw new Error('Could not save the organization. Please try again.');
      }
      if (!response.ok || result.success !== true || !result.organization) {
        throw new Error(result.message || 'Could not save the organization. Please try again.');
      }

      updateOrganizationRow(result.organization);
      dialog.close('saved');
    } catch (error) {
      console.error('[organization-edit] Could not save organization:', error);
      setError(error.message || 'Could not save the organization. Please try again.');
    } finally {
      delete form.dataset.submitting;
      form.removeAttribute('aria-busy');
      formControls.forEach((control) => {
        control.disabled = false;
      });
      if (!dialog.open) activeTrigger = null;
    }
  });
});
