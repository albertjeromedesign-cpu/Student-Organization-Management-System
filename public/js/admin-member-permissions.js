(() => {
  'use strict';

  const form = document.querySelector('[data-member-permission-form]');
  const dialog = document.querySelector('[data-unsaved-permission-dialog]');
  if (!form || !dialog || form.dataset.leaveGuardReady === 'true') return;
  form.dataset.leaveGuardReady = 'true';

  const selfPermissionWarning = document.querySelector('[data-self-permission-warning]');
  const selfPermissionCancelButton = selfPermissionWarning?.querySelector('[data-self-permission-cancel]');
  const selfPermissionConfirmButton = selfPermissionWarning?.querySelector('[data-self-permission-confirm]');
  const isSelfPermissionForm = form.dataset.selfPermissionForm === 'true';
  const saveButton = form.querySelector('[data-member-permission-submit]');
  const saveError = form.querySelector('[data-permission-save-error]');
  const saveErrorMessage = saveError?.querySelector('[data-permission-save-error-message]');
  const saveSuccess = form.querySelector('[data-permission-save-success]');
  const saveSuccessMessage = saveSuccess?.querySelector('[data-permission-save-success-message]');
  const saveAndLeaveButton = dialog.querySelector('[data-unsaved-permission-save]');
  const discardButton = dialog.querySelector('[data-unsaved-permission-discard]');
  const continueButton = dialog.querySelector('[data-unsaved-permission-continue]');
  const dialogError = dialog.querySelector('[data-unsaved-permission-error]');
  const dialogErrorMessage = dialogError?.querySelector('[data-unsaved-permission-error-message]');
  const permissionControls = Array.from(form.elements).filter((control) => control.name === 'permissions');
  const ownMembershipManageControl = permissionControls.find(
    (control) => control.value === 'organization.membership_manage'
  );
  const initiallyHadOwnMembershipManage = ownMembershipManageControl?.checked === true;
  const originalDisabledStates = permissionControls.map((control) => control.disabled);
  const historyStateKey = '__orbitMemberPermissionLeaveGuard';
  const pageUrl = window.location.href;
  const existingHistoryGuard = window.history.state && window.history.state[historyStateKey];
  const historyToken = existingHistoryGuard?.role === 'guard'
    ? existingHistoryGuard.token
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  let originalPermissionState = getPermissionState();
  let pendingNavigation = null;
  let saveInProgress = false;
  let allowNavigation = false;
  let historyGuardReady = false;
  let selfWarningWasLeavePromptOpen = false;

  if (
    !saveButton
    || !saveError
    || !saveErrorMessage
    || !saveSuccess
    || !saveSuccessMessage
    || !saveAndLeaveButton
    || !discardButton
    || !continueButton
    || !dialogError
    || !dialogErrorMessage
    || (isSelfPermissionForm && (
      !selfPermissionWarning
      || !selfPermissionCancelButton
      || !selfPermissionConfirmButton
    ))
  ) {
    console.error('[member-permissions] The unsaved-changes controls are incomplete.');
    return;
  }

  function getPermissionState() {
    return JSON.stringify(Array.from(form.elements)
      .filter((control) => control.name === 'permissions')
      .map((control) => {
        if (control.type === 'checkbox' || control.type === 'radio') {
          return [control.name, control.type, control.value, control.checked];
        }
        if (control.tagName === 'SELECT' && control.multiple) {
          return [control.name, control.type, Array.from(control.selectedOptions).map((option) => option.value)];
        }
        return [control.name, control.type, control.value];
      }));
  }

  function isDirty() {
    return getPermissionState() !== originalPermissionState;
  }

  function clearSaveFeedback() {
    saveError.hidden = true;
    saveSuccess.hidden = true;
    dialogError.hidden = true;
  }

  function showFormError(message) {
    saveErrorMessage.textContent = message;
    saveError.hidden = false;
    saveSuccess.hidden = true;
  }

  function showDialogError(message) {
    dialogErrorMessage.textContent = message;
    dialogError.hidden = false;
  }

  function setSaveBusy(busy) {
    saveInProgress = busy;
    form.setAttribute('aria-busy', String(busy));
    saveButton.disabled = busy;
    saveAndLeaveButton.disabled = busy;
    discardButton.disabled = busy;
    continueButton.disabled = busy;
    if (selfPermissionCancelButton) selfPermissionCancelButton.disabled = busy;
    if (selfPermissionConfirmButton) selfPermissionConfirmButton.disabled = busy;
    dialog.setAttribute('aria-busy', String(busy));
    permissionControls.forEach((control, index) => {
      control.disabled = busy || originalDisabledStates[index];
    });
    saveAndLeaveButton.textContent = busy ? 'Saving…' : 'Save Changes and Leave';
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  function continueEditing() {
    if (saveInProgress) return;
    pendingNavigation = null;
    closeDialog();
  }

  function openDialog() {
    if (dialog.open) return;
    dialogError.hidden = true;
    try {
      dialog.showModal();
      continueButton.focus();
    } catch (error) {
      console.error('[member-permissions] Could not open the unsaved-changes dialog.', error);
      pendingNavigation = null;
      showFormError('Could not open the confirmation dialog. Your permission changes are still on this page.');
    }
  }

  function isRemovingOwnMembershipManagePermission() {
    return isSelfPermissionForm
      && initiallyHadOwnMembershipManage
      && ownMembershipManageControl
      && !ownMembershipManageControl.checked;
  }

  function openSelfPermissionWarning() {
    if (selfPermissionWarning.open) return;
    selfWarningWasLeavePromptOpen = dialog.open;
    if (selfWarningWasLeavePromptOpen) dialog.close();
    try {
      selfPermissionWarning.showModal();
      selfPermissionConfirmButton.focus();
    } catch (error) {
      console.error('[member-permissions] Could not open the self-permission warning.', error);
      const reopenLeavePrompt = selfWarningWasLeavePromptOpen && pendingNavigation;
      selfWarningWasLeavePromptOpen = false;
      if (reopenLeavePrompt) openDialog();
      showFormError('Could not open the confirmation dialog. Your permission changes are still on this page.');
    }
  }

  function cancelSelfPermissionWarning() {
    if (selfPermissionWarning.open) selfPermissionWarning.close();
    const reopenLeavePrompt = selfWarningWasLeavePromptOpen && pendingNavigation;
    selfWarningWasLeavePromptOpen = false;
    if (reopenLeavePrompt) openDialog();
  }

  function performNavigation(destination) {
    allowNavigation = true;
    if (destination.type === 'history') {
      const currentUrl = window.location.href;
      window.history.go(-2);
      window.setTimeout(() => {
        if (window.location.href === currentUrl) allowNavigation = false;
      }, 500);
      return;
    }
    if (destination.type === 'form') {
      if (typeof destination.form.requestSubmit === 'function') {
        destination.form.requestSubmit(destination.submitter || undefined);
      } else {
        destination.form.submit();
      }
      return;
    }
    window.location.assign(destination.href);
  }

  function requestNavigation(destination) {
    if (pendingNavigation || saveInProgress || allowNavigation) return;
    if (!isDirty()) {
      performNavigation(destination);
      return;
    }
    pendingNavigation = destination;
    openDialog();
  }

  function getResponseMessage(parsedResponse, selector) {
    return parsedResponse.querySelector(selector)?.textContent.trim() || '';
  }

  async function savePermissions(selfRevocationConfirmed = false) {
    if (saveInProgress) return;
    const revokesOwnManagePermission = isRemovingOwnMembershipManagePermission();
    if (revokesOwnManagePermission && !selfRevocationConfirmed) {
      openSelfPermissionWarning();
      return;
    }
    const destination = pendingNavigation;
    const submittedPermissionState = getPermissionState();
    const body = new URLSearchParams(new FormData(form));
    clearSaveFeedback();
    setSaveBusy(true);

    try {
      const response = await fetch(form.action, {
        method: 'POST',
        body,
        credentials: 'same-origin',
        headers: { Accept: 'text/html' },
      });
      const html = await response.text();
      const parsedResponse = new DOMParser().parseFromString(html, 'text/html');
      const responseUrl = new URL(response.url, window.location.href);
      const formUrl = new URL(form.action, window.location.href);
      const successMessage = getResponseMessage(parsedResponse, '.flash--success .flash__message');
      const selfReturnUrl = form.dataset.selfPermissionReturnUrl;
      const selfReturnPath = selfReturnUrl
        ? new URL(selfReturnUrl, formUrl).pathname
        : null;
      const redirectedAfterSelfRevocation = revokesOwnManagePermission
        && responseUrl.pathname === selfReturnPath;

      if (
        !response.ok
        || !response.redirected
        || responseUrl.origin !== window.location.origin
        || (responseUrl.pathname !== formUrl.pathname && !redirectedAfterSelfRevocation)
        || successMessage !== 'Member permissions saved.'
      ) {
        const serverMessage = getResponseMessage(parsedResponse, '.flash--error .flash__message');
        throw new Error(serverMessage || 'The permission changes could not be saved. Your selections are still on this page.');
      }

      originalPermissionState = submittedPermissionState;
      saveSuccessMessage.textContent = successMessage;
      saveSuccess.hidden = Boolean(destination);
      setSaveBusy(false);

      if (redirectedAfterSelfRevocation) {
        pendingNavigation = null;
        closeDialog();
        performNavigation({ type: 'url', href: responseUrl.href });
        return;
      }

      if (destination) {
        pendingNavigation = null;
        closeDialog();
        performNavigation(destination);
      }
    } catch (error) {
      console.error('[member-permissions] Could not save permission changes.', error);
      setSaveBusy(false);
      const message = error instanceof TypeError
        ? 'Could not save your permission changes. Check your connection and try again.'
        : error.message;
      if (pendingNavigation && dialog.open) {
        showDialogError(message);
      } else {
        showFormError(message);
      }
    }
  }

  function isPageHistoryState(state) {
    return state
      && state[historyStateKey]?.token === historyToken
      && state[historyStateKey]?.role === 'page';
  }

  function isGuardHistoryState(state) {
    return state
      && state[historyStateKey]?.token === historyToken
      && state[historyStateKey]?.role === 'guard';
  }

  try {
    const currentState = window.history.state && typeof window.history.state === 'object'
      ? window.history.state
      : {};
    if (isGuardHistoryState(currentState)) {
      historyGuardReady = true;
    } else {
      const pageState = {
        ...currentState,
        [historyStateKey]: { token: historyToken, role: 'page' },
      };
      window.history.replaceState(pageState, '', pageUrl);
      window.history.pushState({
        ...pageState,
        [historyStateKey]: { token: historyToken, role: 'guard' },
      }, '', pageUrl);
      historyGuardReady = true;
    }
  } catch (error) {
    console.error('[member-permissions] Could not initialize browser-back protection.', error);
  }

  form.addEventListener('submit', (event) => {
    if (allowNavigation) return;
    event.preventDefault();
    if (saveInProgress || pendingNavigation) return;
    void savePermissions();
  });

  document.addEventListener('click', (event) => {
    if (
      !event.target
      || typeof event.target.closest !== 'function'
      || event.defaultPrevented
      || event.button !== 0
      || event.metaKey
      || event.ctrlKey
      || event.shiftKey
      || event.altKey
    ) return;
    const link = event.target.closest('a[href]');
    if (!link || link.hasAttribute('download')) return;
    if (link.target && link.target !== '_self') return;

    const destination = new URL(link.href, window.location.href);
    if (destination.origin !== window.location.origin) return;
    if (
      destination.pathname === window.location.pathname
      && destination.search === window.location.search
    ) return;
    if (pendingNavigation || saveInProgress || allowNavigation) {
      event.preventDefault();
      return;
    }
    if (!isDirty()) return;

    event.preventDefault();
    requestNavigation({ type: 'url', href: destination.href });
  });

  document.addEventListener('submit', (event) => {
    const outgoingForm = event.target;
    if (
      outgoingForm === form
      || allowNavigation
      || !isDirty()
      || (outgoingForm.target && outgoingForm.target !== '_self')
    ) return;
    const destination = new URL(outgoingForm.action, window.location.href);
    if (destination.origin !== window.location.origin) return;
    event.preventDefault();
    requestNavigation({
      type: 'form',
      form: outgoingForm,
      submitter: event.submitter || null,
    });
  });

  window.addEventListener('popstate', (event) => {
    if (allowNavigation || !historyGuardReady || isGuardHistoryState(event.state)) return;
    if (!isPageHistoryState(event.state)) return;

    if (pendingNavigation || saveInProgress) {
      try {
        window.history.pushState({
          ...event.state,
          [historyStateKey]: { token: historyToken, role: 'guard' },
        }, '', pageUrl);
      } catch (error) {
        console.error('[member-permissions] Could not restore the Manage Permissions history entry.', error);
        showFormError('Could not safely handle browser navigation. Your permission changes are still on this page.');
      }
      return;
    }
    if (!isDirty()) {
      allowNavigation = true;
      window.history.back();
      return;
    }

    pendingNavigation = { type: 'history' };
    try {
      window.history.pushState({
        ...event.state,
        [historyStateKey]: { token: historyToken, role: 'guard' },
      }, '', pageUrl);
      openDialog();
    } catch (error) {
      console.error('[member-permissions] Could not restore the Manage Permissions history entry.', error);
      pendingNavigation = null;
      showFormError('Could not safely handle browser navigation. Your permission changes are still on this page.');
    }
  });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) allowNavigation = false;
  });

  window.addEventListener('beforeunload', (event) => {
    if (!isDirty() || allowNavigation) return;
    event.preventDefault();
    event.returnValue = '';
  });

  saveAndLeaveButton.addEventListener('click', () => {
    if (!pendingNavigation || saveInProgress) return;
    void savePermissions();
  });
  discardButton.addEventListener('click', () => {
    if (!pendingNavigation || saveInProgress) return;
    const destination = pendingNavigation;
    pendingNavigation = null;
    form.reset();
    originalPermissionState = getPermissionState();
    closeDialog();
    performNavigation(destination);
  });
  continueButton.addEventListener('click', continueEditing);
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    continueEditing();
  });
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) continueEditing();
  });
  if (selfPermissionWarning) {
    selfPermissionCancelButton.addEventListener('click', cancelSelfPermissionWarning);
    selfPermissionConfirmButton.addEventListener('click', () => {
      if (!selfPermissionWarning.open || saveInProgress) return;
      selfPermissionWarning.close();
      selfWarningWasLeavePromptOpen = false;
      void savePermissions(true);
    });
    selfPermissionWarning.addEventListener('cancel', (event) => {
      event.preventDefault();
      cancelSelfPermissionWarning();
    });
    selfPermissionWarning.addEventListener('click', (event) => {
      if (event.target === selfPermissionWarning) cancelSelfPermissionWarning();
    });
  }
})();
