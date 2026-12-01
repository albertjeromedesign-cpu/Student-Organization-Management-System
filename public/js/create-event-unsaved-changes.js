(function () {
  'use strict';

  const form = document.querySelector('[data-create-event-unsaved]');
  const dialog = document.querySelector('[data-unsaved-event-dialog]');
  if (!form || !dialog) return;

  const stayButton = dialog.querySelector('[data-unsaved-event-stay]');
  const saveButton = dialog.querySelector('[data-unsaved-event-save]');
  const discardButton = dialog.querySelector('[data-unsaved-event-discard]');
  const errorAlert = document.querySelector('[data-create-event-draft-error]');
  const errorMessage = errorAlert?.querySelector('[data-create-event-draft-error-message]');
  const historyStateKey = '__orbitCreateEventLeaveGuard';
  const historyToken = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const pageUrl = window.location.href;
  const initialFormState = getFormState();
  const initiallyDirty = form.hasAttribute('data-create-event-initially-dirty');
  let pendingNavigation = null;
  let saveInProgress = false;
  let allowNavigation = false;
  let historyGuardReady = false;

  if (!stayButton || !saveButton || !discardButton || !errorAlert || !errorMessage) {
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
    if (
      destination.pathname === window.location.pathname
      && destination.search === window.location.search
    ) return;
    if (pendingNavigation || saveInProgress) {
      event.preventDefault();
      return;
    }
    if (!isDirty()) return;

    event.preventDefault();
    requestNavigation({ type: 'url', href: destination.href });
  });

  window.addEventListener('popstate', (event) => {
    if (allowNavigation || !historyGuardReady) return;
    if (isPageHistoryState(event.state)) {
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
    event.preventDefault();
    event.returnValue = '';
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
