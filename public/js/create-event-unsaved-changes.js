(function () {
  'use strict';

  const form = document.querySelector('[data-create-event-unsaved]');
  const dialog = document.querySelector('[data-unsaved-event-dialog]');
  if (!form || !dialog) return;

  const stayButton = dialog.querySelector('[data-unsaved-event-stay]');
  const saveButton = dialog.querySelector('[data-unsaved-event-save]');
  const discardButton = dialog.querySelector('[data-unsaved-event-discard]');
  const publishDialog = document.querySelector('[data-publish-event-dialog]');
  const publishButton = form.querySelector('[data-publish-event-submit]');
  const publishConfirmButton = publishDialog?.querySelector('[data-publish-event-confirm]');
  const publishCancelButton = publishDialog?.querySelector('[data-publish-event-cancel]');
  const draftButton = form.querySelector('[data-save-event-draft-submit]');
  const errorAlert = document.querySelector('[data-create-event-draft-error]');
  const errorMessage = errorAlert?.querySelector('[data-create-event-draft-error-message]');
  const historyStateKey = '__orbitCreateEventLeaveGuard';
  const workspaceContextHistoryKey = '__orbitCreateEventWorkspaceContext';
  const historyToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const pageUrl = window.location.href;
  const initialFormState = getFormState();
  const initiallyDirty = form.hasAttribute('data-create-event-initially-dirty');
  let pendingNavigation = null;
  let saveInProgress = false;
  let allowNavigation = false;
  let intentionalFormSubmission = false;
  let publishConfirmationPending = false;
  let publishSubmissionStarted = false;
  let draftSubmissionStarted = false;
  let historyGuardReady = false;
  let workspaceContextNavigationInProgress = false;
  let workspaceContextRequestId = 0;
  let workspaceContextUrl = pageUrl;

  if (
    !stayButton
    || !saveButton
    || !discardButton
    || !publishDialog
    || !publishButton
    || !publishConfirmButton
    || !publishCancelButton
    || !draftButton
    || !errorAlert
    || !errorMessage
  ) {
    console.error('[event-form] The unsaved-changes dialog is incomplete.');
    return;
  }

  function getFormState() {
    return JSON.stringify(Array.from(form.elements)
      .filter((control) => {
        return control.name && !['button', 'submit', 'reset', 'image'].includes(control.type);
      })
      .map((control) => {
        if (control.type === 'checkbox' || control.type === 'radio') {
          return [control.name, control.type, control.value, control.checked];
        }
        if (control.type === 'file') {
          return [control.name, Array.from(control.files || []).map((file) => [
            file.name,
            file.size,
            file.lastModified,
          ])];
        }
        if (control.tagName === 'SELECT' && control.multiple) {
          return [control.name, Array.from(control.selectedOptions).map((option) => option.value)];
        }
        return [control.name, control.type, control.value];
      }));
  }

  function isDirty() {
    return initiallyDirty || getFormState() !== initialFormState;
  }

  function setSaveBusy(busy) {
    saveInProgress = busy;
    stayButton.disabled = busy;
    saveButton.disabled = busy;
    discardButton.disabled = busy;
    dialog.setAttribute('aria-busy', String(busy));
    saveButton.textContent = busy ? 'Saving…' : 'Save as Draft';
  }

  function showError(message) {
    errorMessage.textContent = message;
    errorAlert.hidden = false;
  }

  function closeDialog() {
    if (dialog.open) dialog.close();
  }

  function setPublishBusy(busy) {
    publishConfirmButton.disabled = busy;
    publishCancelButton.disabled = busy;
    publishDialog.setAttribute('aria-busy', String(busy));
    publishConfirmButton.textContent = busy ? 'Publishing…' : 'Publish Event';
  }

  function openPublishDialog() {
    if (publishDialog.open || publishSubmissionStarted || draftSubmissionStarted) return;
    errorAlert.hidden = true;
    try {
      publishDialog.showModal();
      publishCancelButton.focus();
    } catch (error) {
      console.error('[event-form] Could not open the publish confirmation dialog.', error);
      showError('Could not open the publish confirmation. Your event details are still on this page.');
    }
  }

  function cancelPublish() {
    if (publishSubmissionStarted) return;
    publishConfirmationPending = false;
    setPublishBusy(false);
    if (publishDialog.open) publishDialog.close();
  }

  function confirmPublish() {
    if (publishConfirmationPending || publishSubmissionStarted || draftSubmissionStarted) return;
    if (typeof form.requestSubmit !== 'function') {
      showError('Your browser cannot safely submit this event. Please use a current browser and try again.');
      return;
    }

    publishConfirmationPending = true;
    setPublishBusy(true);
    try {
      form.requestSubmit(publishButton);
    } catch (error) {
      publishConfirmationPending = false;
      setPublishBusy(false);
      console.error('[event-form] Could not submit the confirmed event.', error);
      showError('The event could not be submitted. Your entered details are still on this page.');
    }
  }

  function stayOnPage() {
    if (saveInProgress) return;
    pendingNavigation = null;
    closeDialog();
  }

  function openDialog() {
    if (dialog.open) return;
    errorAlert.hidden = true;
    try {
      dialog.showModal();
      stayButton.focus();
    } catch (error) {
      console.error('[event-form] Could not open the unsaved-changes dialog.', error);
      pendingNavigation = null;
      showError('Could not open the confirmation dialog. Your event details are still on this page.');
    }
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

  function performNavigation(destination) {
    allowNavigation = true;
    if (destination.type === 'history') {
      window.history.go(-2);
      return;
    }
    window.location.assign(destination.href);
  }

  function isSavedDraftRedirect(response) {
    if (!response.redirected) return false;
    const formPath = new URL(form.action, window.location.href).pathname.replace(/\/$/, '');
    const responseUrl = new URL(response.url, window.location.href);
    const savedDraftPath = new RegExp(`^${formPath}/[1-9]\\d*/?$`);
    return responseUrl.origin === window.location.origin && savedDraftPath.test(responseUrl.pathname);
  }

  function isWorkspaceCalendarNavigation(link, destination) {
    return Boolean(
      link.closest('.workspace-context')
      && destination.pathname === window.location.pathname
      && destination.href !== window.location.href
      && (destination.searchParams.has('workspaceMonth') || destination.searchParams.has('workspaceDate'))
    );
  }

  async function fetchWorkspaceContext(url, requestId) {
    const response = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'text/html' },
    });
    if (!response.ok) throw new Error('The workspace calendar could not be updated.');

    const html = await response.text();
    if (requestId !== workspaceContextRequestId) return null;

    const nextDocument = new DOMParser().parseFromString(html, 'text/html');
    const nextContext = nextDocument.querySelector('.workspace-context');
    const currentContext = document.querySelector('.workspace-context');
    if (!nextContext || !currentContext) {
      throw new Error('The updated workspace calendar was not available.');
    }

    return { currentContext, nextContext, requestId };
  }

  async function navigateWorkspaceCalendar(destination) {
    if (workspaceContextNavigationInProgress) return;
    workspaceContextNavigationInProgress = true;
    const requestId = ++workspaceContextRequestId;

    try {
      const context = await fetchWorkspaceContext(destination.href, requestId);
      if (!context || pendingNavigation || saveInProgress || allowNavigation) return;

      const currentState = window.history.state && typeof window.history.state === 'object'
        ? window.history.state
        : {};
      window.history.pushState({
        ...currentState,
        [workspaceContextHistoryKey]: { token: historyToken },
      }, '', destination.href);
      context.currentContext.replaceWith(context.nextContext);
      workspaceContextUrl = destination.href;
    } catch (error) {
      if (requestId !== workspaceContextRequestId) return;
      console.error('[event-form] Could not update the workspace calendar.', error);
      showError('Could not update the calendar. Your event details are still on this page.');
    } finally {
      if (requestId === workspaceContextRequestId) {
        workspaceContextNavigationInProgress = false;
      }
    }
  }

  async function restoreWorkspaceCalendar(url) {
    const requestId = ++workspaceContextRequestId;
    try {
      const context = await fetchWorkspaceContext(url, requestId);
      if (context) {
        context.currentContext.replaceWith(context.nextContext);
        workspaceContextUrl = url;
      }
    } catch (error) {
      if (requestId !== workspaceContextRequestId) return;
      console.error('[event-form] Could not restore the workspace calendar.', error);
      showError('Could not restore the calendar view. Your event details are still on this page.');
    }
  }

  async function saveDraftAndNavigate() {
    if (!pendingNavigation || saveInProgress) return;
    const destination = pendingNavigation;
    const body = new FormData(form);
    body.set('eventAction', 'draft');
    errorAlert.hidden = true;
    setSaveBusy(true);

    try {
      const response = await fetch(form.action, {
        method: 'POST',
        body,
        credentials: 'same-origin',
        headers: { Accept: 'text/html' },
      });
      if (!response.ok) {
        throw new Error(response.status === 400
          ? 'The event could not be saved as a draft. Review the event details and try again.'
          : 'The event draft could not be saved. Your changes are still on this page.');
      }
      if (!isSavedDraftRedirect(response)) {
        throw new Error('The server did not confirm that the event draft was saved. Your changes are still on this page.');
      }

      pendingNavigation = null;
      setSaveBusy(false);
      closeDialog();
      performNavigation(destination);
    } catch (error) {
      console.error('[event-form] Could not save the event draft before navigation.', error);
      pendingNavigation = null;
      setSaveBusy(false);
      closeDialog();
      showError(error instanceof TypeError
        ? 'Could not save your event as a draft. Check your connection and try again.'
        : error.message);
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

  function isWorkspaceContextHistoryState(state) {
    return state && state[workspaceContextHistoryKey]?.token === historyToken;
  }

  try {
    const currentState = window.history.state && typeof window.history.state === 'object'
      ? window.history.state
      : {};
    const pageState = {
      ...currentState,
      [historyStateKey]: { token: historyToken, role: 'page' },
    };
    const guardState = {
      ...currentState,
      [historyStateKey]: { token: historyToken, role: 'guard' },
    };
    window.history.replaceState(pageState, '', pageUrl);
    window.history.pushState(guardState, '', pageUrl);
    historyGuardReady = true;
  } catch (error) {
    console.error('[event-form] Could not initialize browser-back protection.', error);
  }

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
    if (pendingNavigation || saveInProgress) {
      event.preventDefault();
      return;
    }
    if (destination.pathname === window.location.pathname) {
      if (isWorkspaceCalendarNavigation(link, destination)) {
        event.preventDefault();
        void navigateWorkspaceCalendar(destination);
      }
      return;
    }
    if (!isDirty()) return;

    event.preventDefault();
    requestNavigation({ type: 'url', href: destination.href });
  });

  window.addEventListener('popstate', (event) => {
    workspaceContextRequestId += 1;
    workspaceContextNavigationInProgress = false;
    if (allowNavigation || !historyGuardReady) return;
    if (isWorkspaceContextHistoryState(event.state) || isGuardHistoryState(event.state)) {
      void restoreWorkspaceCalendar(window.location.href);
      return;
    }
    if (isPageHistoryState(event.state)) {
      if (workspaceContextUrl !== window.location.href) {
        void restoreWorkspaceCalendar(window.location.href);
      }
      if (pendingNavigation || saveInProgress) {
        try {
          const guardState = {
            ...event.state,
            [historyStateKey]: { token: historyToken, role: 'guard' },
          };
          window.history.pushState(guardState, '', pageUrl);
        } catch (error) {
          console.error('[event-form] Could not restore the Create Event history entry.', error);
          showError('Could not safely handle browser navigation. Your event details are still on this page.');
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
        const guardState = {
          ...event.state,
          [historyStateKey]: { token: historyToken, role: 'guard' },
        };
        window.history.pushState(guardState, '', pageUrl);
        openDialog();
      } catch (error) {
        console.error('[event-form] Could not restore the Create Event history entry.', error);
        pendingNavigation = null;
        showError('Could not safely handle browser navigation. Your event details are still on this page.');
      }
    }
  });

  window.addEventListener('beforeunload', (event) => {
    if (!isDirty() || allowNavigation) return;
    if (intentionalFormSubmission) {
      intentionalFormSubmission = false;
      return;
    }
    event.preventDefault();
    event.returnValue = '';
  });

  form.addEventListener('submit', (event) => {
    if (publishSubmissionStarted || draftSubmissionStarted) {
      event.preventDefault();
      return;
    }

    if (event.submitter === draftButton || event.submitter?.value === 'draft') {
      draftSubmissionStarted = true;
      intentionalFormSubmission = true;
      return;
    }

    if (!publishConfirmationPending) {
      event.preventDefault();
      openPublishDialog();
      return;
    }

    if (event.submitter !== publishButton) {
      event.preventDefault();
      return;
    }

    publishSubmissionStarted = true;
    intentionalFormSubmission = true;
  });

  publishConfirmButton.addEventListener('click', confirmPublish);
  publishCancelButton.addEventListener('click', cancelPublish);
  publishDialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    cancelPublish();
  });
  publishDialog.addEventListener('click', (event) => {
    if (event.target === publishDialog) cancelPublish();
  });

  stayButton.addEventListener('click', stayOnPage);
  saveButton.addEventListener('click', saveDraftAndNavigate);
  discardButton.addEventListener('click', () => {
    if (!pendingNavigation || saveInProgress) return;
    const destination = pendingNavigation;
    pendingNavigation = null;
    closeDialog();
    performNavigation(destination);
  });
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault();
    stayOnPage();
  });
})();
