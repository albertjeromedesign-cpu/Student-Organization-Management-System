(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    var dialog = document.querySelector('[data-user-edit-dialog]');
    var sectionsTemplate = document.querySelector('[data-user-edit-sections-template]');
    if (!dialog || !sectionsTemplate || typeof dialog.showModal !== 'function') return;

    var loading = dialog.querySelector('[data-user-edit-loading]');
    var errorMessage = dialog.querySelector('[data-user-edit-error]');
    var content = dialog.querySelector('[data-user-edit-content]');
    var headerStatus = dialog.querySelector('[data-user-edit-header-status]');
    var closeButton = dialog.querySelector('[data-user-edit-close]');
    var loadController = null;
    var currentUser = null;
    var returnFocus = null;
    var updatePending = false;

    function statusLabel(status) {
      return ({ active: 'Active', pending: 'Pending', suspended: 'Suspended', deleted: 'Deleted' })[status] || status;
    }

    function setStatusBadge(element, status) {
      if (!element) return;
      element.className = 'status-badge status-badge--' + status;
      element.textContent = statusLabel(status);
    }

    function setError(message) {
      errorMessage.textContent = message;
      errorMessage.hidden = false;
    }

    async function readJsonResponse(response, fallbackMessage) {
      var body = await response.text();
      var data;
      try {
        data = JSON.parse(body);
      } catch {
        throw new Error(fallbackMessage);
      }
      if (!response.ok || !data.success) {
        throw new Error(data.message || fallbackMessage);
      }
      return data;
    }

    function isDirty() {
      return Array.from(content.querySelectorAll('[data-user-edit-update]')).some(function (form) {
        var changedSelect = Array.from(form.querySelectorAll('select')).some(function (select) {
          return select.value !== select.dataset.initialValue;
        });
        var changedCheckbox = Array.from(form.querySelectorAll('[data-user-edit-dirty]')).some(function (checkbox) {
          return String(checkbox.checked) !== checkbox.dataset.initialChecked;
        });
        return changedSelect || changedCheckbox;
      });
    }

    function hasPendingOperation() {
      return updatePending || Boolean(dialog.querySelector(
        'form[data-admin-user-delete][aria-busy="true"], form[data-admin-user-delete][data-delete-confirming="true"]'
      ));
    }

    async function confirmDiscard() {
      if (!isDirty()) return true;
      if (!window.OrbitConfirm || typeof window.OrbitConfirm.confirm !== 'function') {
        setError('The confirmation dialog is unavailable. Your changes have not been discarded.');
        return false;
      }
      try {
        return await window.OrbitConfirm.confirm({
          context: 'Edit user',
          title: 'Discard unsaved changes?',
          message: 'Your account status, department, or Student Role selection has not been updated.',
          confirmLabel: 'Discard changes',
          variant: 'danger',
        });
      } catch (error) {
        console.error('[admin-users] Could not confirm discarding user edits:', error);
        setError('Could not open the confirmation dialog. Your changes have not been discarded.');
        return false;
      }
    }

    async function requestClose(fromBackdrop) {
      if (hasPendingOperation()) return;
      if (fromBackdrop && (isDirty() || loadController)) return;
      if (!fromBackdrop && !(await confirmDiscard())) return;
      if (loadController) {
        loadController.abort();
        loadController = null;
      }
      dialog.close();
    }

    function populateOptions(select, options, selectedValue, placeholder) {
      select.replaceChildren();
      if (placeholder) {
        var placeholderOption = document.createElement('option');
        placeholderOption.value = '';
        placeholderOption.textContent = placeholder;
        select.appendChild(placeholderOption);
      }
      options.forEach(function (item) {
        var option = document.createElement('option');
        option.value = String(item.value);
        option.textContent = item.label;
        select.appendChild(option);
      });
      select.value = selectedValue == null ? '' : String(selectedValue);
      select.dataset.initialValue = select.value;
    }

    function prepareContent(data) {
      var user = data.user;
      var fragment = sectionsTemplate.content.cloneNode(true);
      var sections = fragment.querySelector('.admin-user-edit-sections');
      sections.querySelector('[data-user-field="fullName"]').textContent = user.fullName || 'Name unavailable';
      sections.querySelector('[data-user-field="email"]').textContent = user.email;
      sections.querySelector('[data-user-field="id"]').textContent = String(user.id);

      var statusSelect = sections.querySelector('[name="status"]');
      populateOptions(
        statusSelect,
        data.accountStatuses.map(function (status) {
          return { value: status, label: statusLabel(status) };
        }),
        user.accountStatus
      );

      var departmentSelect = sections.querySelector('[name="collegeDepartmentId"]');
      var departmentForm = departmentSelect.closest('form');
      populateOptions(
        departmentSelect,
        data.collegeDepartments.map(function (department) {
          return { value: department.id, label: department.name };
        }),
        user.collegeDepartmentId,
        'Select a College Department'
      );
      var currentDepartmentIsAvailable = data.collegeDepartments.some(function (department) {
        return Number(department.id) === Number(user.collegeDepartmentId);
      });
      if (user.collegeDepartmentId && !currentDepartmentIsAvailable && user.collegeDepartmentName) {
        var currentDepartment = document.createElement('p');
        currentDepartment.className = 'form-hint admin-user-edit-current-department';
        currentDepartment.textContent = 'Current assignment: ' + user.collegeDepartmentName;
        departmentForm.parentNode.insertBefore(currentDepartment, departmentForm);
      } else if (!user.collegeDepartmentId) {
        var unassignedDepartment = document.createElement('p');
        unassignedDepartment.className = 'form-hint admin-user-edit-current-department';
        unassignedDepartment.textContent = 'No College Department is currently assigned.';
        departmentForm.parentNode.insertBefore(unassignedDepartment, departmentForm);
      }
      if (data.hasAmbiguousCollegeDepartment) {
        sections.querySelector('[data-user-edit-department-warning]').hidden = false;
      }

      var studentRoleForm = sections.querySelector('[data-user-edit-update="student-role"]');
      var studentRoleCheckbox = sections.querySelector('[data-student-role-control]');
      var studentRoleValue = sections.querySelector('[data-student-role-value]');
      var studentRoleState = sections.querySelector('[data-student-role-state]');
      var studentRoleReadonly = sections.querySelector('[data-student-role-readonly]');
      var studentRoleReadonlyState = sections.querySelector('[data-student-role-readonly-state]');
      var hasStudentRole = Boolean(data.hasStudentRole);
      studentRoleCheckbox.checked = hasStudentRole;
      studentRoleCheckbox.dataset.initialChecked = String(hasStudentRole);
      studentRoleValue.value = String(hasStudentRole);
      studentRoleState.textContent = hasStudentRole ? 'Enabled' : 'Disabled';
      studentRoleReadonlyState.textContent = hasStudentRole ? 'Enabled' : 'Disabled';
      studentRoleCheckbox.addEventListener('change', function () {
        studentRoleValue.value = String(studentRoleCheckbox.checked);
        studentRoleState.textContent = studentRoleCheckbox.checked ? 'Enabled' : 'Disabled';
      });

      if (!data.canManageUsers) {
        sections.querySelectorAll('[data-user-edit-update]').forEach(function (form) {
          form.remove();
        });
        studentRoleReadonly.hidden = false;
      }
      if (!data.canManageUsers || user.accountStatus === 'deleted' || Number(user.id) === Number(dialog.dataset.currentUserId)) {
        sections.querySelector('[data-user-edit-danger-zone]').remove();
      }
      if (!data.collegeDepartments.length && data.canManageUsers) {
        sections.querySelector('[data-user-edit-update="department"]').remove();
        sections.querySelector('[data-user-edit-no-departments]').hidden = false;
      }
      var statusForm = sections.querySelector('[data-user-edit-update="status"]');
      if (user.accountStatus === 'deleted' && statusForm) statusForm.remove();
      if (statusForm) statusForm.action = '/admin/users/' + encodeURIComponent(user.id) + '/status';
      if (departmentForm) {
        departmentForm.action = '/admin/users/' + encodeURIComponent(user.id) + '/college-department';
      }
      if (user.accountStatus === 'deleted' && studentRoleForm) {
        studentRoleForm.remove();
        studentRoleReadonly.hidden = false;
      }
      if (studentRoleForm) {
        studentRoleForm.action = '/admin/users/' + encodeURIComponent(user.id) + '/role';
      }
      var deleteForm = sections.querySelector('[data-admin-user-delete]');
      if (deleteForm) {
        var safeName = user.fullName || 'this user';
        deleteForm.action = '/admin/users/' + encodeURIComponent(user.id) + '/delete';
        deleteForm.dataset.userName = safeName;
        deleteForm.dataset.confirmContext = 'Delete user';
        deleteForm.dataset.confirmTitle = 'Delete this user account?';
        deleteForm.dataset.confirmMessage =
          "Mark " + safeName + "'s account as deleted? They will lose access, and historical records will be retained.";
        deleteForm.dataset.confirmLabel = 'Delete user';
        deleteForm.dataset.confirmVariant = 'danger';
      }

      content.replaceChildren(fragment);
      content.hidden = false;
      currentUser = user;
      setStatusBadge(headerStatus, user.accountStatus);
      headerStatus.hidden = false;
    }

    async function loadUser(trigger) {
      if (hasPendingOperation()) return;
      returnFocus = trigger;
      var actionsMenu = trigger.closest('.user-actions');
      if (actionsMenu) actionsMenu.open = false;
      if (dialog.open) {
        if (!(await confirmDiscard())) return;
        if (loadController) loadController.abort();
      } else {
        dialog.showModal();
        document.body.classList.add('admin-user-edit-open');
      }

      currentUser = null;
      content.replaceChildren();
      content.hidden = true;
      errorMessage.hidden = true;
      errorMessage.textContent = '';
      headerStatus.hidden = true;
      loading.hidden = false;
      loadController = new AbortController();
      var activeController = loadController;

      try {
        var response = await fetch(trigger.dataset.userEditUrl, {
          credentials: 'same-origin',
          headers: { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' },
          signal: activeController.signal,
        });
        var data = await readJsonResponse(response, 'User details could not be loaded. Please try again.');
        if (loadController !== activeController || !dialog.open) return;
        prepareContent(data);
        closeButton.focus();
      } catch (error) {
        if (error.name === 'AbortError') return;
        console.error('[admin-users] Could not load user details:', error);
        setError(error.message || 'User details could not be loaded. Please try again.');
      } finally {
        if (loadController === activeController) {
          loadController = null;
          loading.hidden = true;
        }
      }
    }

    function setFormFeedback(form, message, isError) {
      var feedback = form.querySelector('.admin-user-edit-form__feedback');
      if (!feedback) return;
      feedback.hidden = false;
      feedback.textContent = message;
      feedback.className = 'admin-user-edit-form__feedback' + (isError ? ' is-error' : ' is-success');
      feedback.setAttribute('role', isError ? 'alert' : 'status');
    }

    async function submitUpdate(form) {
      if (updatePending) return;
      var button = form.querySelector('button[type="submit"]');
      var select = form.querySelector('select');
      var studentRoleCheckbox = form.querySelector('[data-student-role-control]');
      if (!button || (!select && !studentRoleCheckbox)) return;

      var body = new URLSearchParams(new FormData(form));
      updatePending = true;
      var originalLabel = button.textContent.trim();
      var updateControls = Array.from(content.querySelectorAll(
        'form[data-user-edit-update] button[type="submit"], form[data-user-edit-update] select, form[data-user-edit-update] [data-student-role-control]'
      ));
      updateControls.forEach(function (control) {
        control.dataset.wasDisabled = String(control.disabled);
        control.disabled = true;
      });
      button.textContent = 'Updating...';
      form.setAttribute('aria-busy', 'true');
      setFormFeedback(form, 'Updating...', false);

      try {
        var response = await fetch(form.action, {
          method: 'POST',
          body: body,
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'X-Requested-With': 'XMLHttpRequest',
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
          },
        });
        var data = await readJsonResponse(response, 'The update could not be completed. Please try again.');

        if (form.dataset.userEditUpdate === 'status') {
          currentUser.accountStatus = data.accountStatus;
          setStatusBadge(headerStatus, data.accountStatus);
          select.value = data.accountStatus;
        } else if (form.dataset.userEditUpdate === 'department') {
          currentUser.collegeDepartmentId = data.collegeDepartmentId;
          currentUser.collegeDepartmentName = data.collegeDepartmentName;
          select.value = String(data.collegeDepartmentId);
          content.querySelector('.admin-user-edit-current-department')?.remove();
        } else if (form.dataset.userEditUpdate === 'student-role') {
          currentUser.hasStudentRole = data.studentRoleEnabled;
          studentRoleCheckbox.checked = data.studentRoleEnabled;
          studentRoleCheckbox.dataset.initialChecked = String(data.studentRoleEnabled);
          form.querySelector('[data-student-role-value]').value = String(data.studentRoleEnabled);
          form.querySelector('[data-student-role-state]').textContent = data.studentRoleEnabled ? 'Enabled' : 'Disabled';
        }
        if (select) select.dataset.initialValue = select.value;
        setFormFeedback(form, data.message || 'Updated successfully.', false);
        if (!Object.prototype.hasOwnProperty.call(data, 'accountStatus') &&
            !Object.prototype.hasOwnProperty.call(data, 'collegeDepartmentName') &&
            !Object.prototype.hasOwnProperty.call(data, 'studentRoleEnabled') &&
            data.redirectUrl) {
          window.location.assign(data.redirectUrl);
        }
      } catch (error) {
        console.error('[admin-users] User settings update failed:', error);
        setFormFeedback(form, error.message || 'The update could not be completed. Please try again.', true);
      } finally {
        updatePending = false;
        form.removeAttribute('aria-busy');
        updateControls.forEach(function (control) {
          control.disabled = control.dataset.wasDisabled === 'true';
          delete control.dataset.wasDisabled;
        });
        button.textContent = originalLabel;
      }
    }

    document.addEventListener('click', function (event) {
      var trigger = event.target.closest('[data-user-edit-trigger]');
      if (trigger) {
        event.preventDefault();
        loadUser(trigger);
        return;
      }
      if (event.target === dialog) requestClose(true);
      if (event.target.closest('[data-user-edit-close]')) requestClose(false);
    });

    document.addEventListener('submit', function (event) {
      var form = event.target.closest('form[data-user-edit-update]');
      if (!form) return;
      event.preventDefault();
      submitUpdate(form);
    });

    dialog.addEventListener('cancel', function (event) {
      if (hasPendingOperation() || isDirty()) {
        event.preventDefault();
        requestClose(false);
      }
    });
    dialog.addEventListener('close', function () {
      document.body.classList.remove('admin-user-edit-open');
      if (loadController) {
        loadController.abort();
        loadController = null;
      }
      currentUser = null;
      if (returnFocus && document.contains(returnFocus)) returnFocus.focus();
      returnFocus = null;
    });
  });
})();
