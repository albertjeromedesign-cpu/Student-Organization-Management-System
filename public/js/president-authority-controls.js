(function initializePresidentAuthorityControls() {
  const page = document.querySelector('[data-president-authority-url]');
  if (!page) return;

  const controls = Array.from(page.querySelectorAll('[data-president-authority-control]'));
  const status = page.querySelector('[data-president-authority-status]');
  if (!controls.length) return;

  const setStatus = (message, isError = false) => {
    if (!status) return;
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('organization-year-admin__reorder-status--error', isError);
  };
  let submitting = false;

  function applyDesignation(designation) {
    page.dataset.activeAuthorityId = designation ? String(designation.id) : '';
    page.dataset.activePresidentName = designation
      ? [designation.first_name, designation.middle_name, designation.last_name].filter(Boolean).join(' ')
      : '';

    controls.forEach((control) => {
      const active = Boolean(designation)
        && String(designation.membership_id) === control.dataset.membershipId
        && String(designation.assignment_id) === control.dataset.assignmentId
        && String(designation.user_id) === control.dataset.userId;
      const row = control.closest('[data-position-row]');
      const indicator = row?.querySelector('[data-president-authority-indicator]');
      control.classList.toggle('president-authority-control--active', active);
      control.setAttribute('aria-pressed', active ? 'true' : 'false');
      control.setAttribute(
        'aria-label',
        active
          ? `Revoke President Authority from ${control.dataset.userName} for ${page.dataset.academicYearName}`
          : `${designation ? 'Replace' : 'Designate'} President Authority with ${control.dataset.userName} for ${page.dataset.academicYearName}`
      );
      control.textContent = active
        ? 'Revoke President Authority'
        : (designation ? 'Replace President Authority' : 'Designate as President Authority');
      control.dataset.authorityAction = active
        ? 'revoke'
        : (designation ? 'replace' : 'designate');
      control.disabled = submitting;
      if (indicator) indicator.hidden = !active;
    });
  }

  async function readJson(response, action) {
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`The server returned an unexpected response while ${action}.`);
    }
    const result = await response.json();
    if (!response.ok || result.success !== true) {
      throw new Error(result.message || `Could not ${action}.`);
    }
    return result;
  }

  async function refreshDesignation() {
    const response = await fetch(page.dataset.presidentAuthorityUrl, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
    });
    const result = await readJson(response, 'load President Authority');
    applyDesignation(result.designation || null);
    return result.designation || null;
  }

  controls.forEach((control) => {
    control.addEventListener('click', async (event) => {
      event.preventDefault();
      if (submitting || control.disabled) return;

      const currentAuthorityId = page.dataset.activeAuthorityId;
      const action = control.dataset.authorityAction;
      if (action === 'replace' || action === 'revoke') {
        if (!window.OrbitConfirm || typeof window.OrbitConfirm.confirm !== 'function') {
          setStatus('Could not open the confirmation dialog. Please refresh the page and try again.', true);
          return;
        }

        let confirmed;
        try {
          const currentName = page.dataset.activePresidentName || 'the currently designated officer';
          const isRevoking = action === 'revoke';
          confirmed = await window.OrbitConfirm.confirm({
            context: isRevoking ? 'Revoke President Authority' : 'Replace President Authority',
            title: isRevoking
              ? `Revoke President Authority from ${control.dataset.userName}?`
              : `Designate ${control.dataset.userName} instead?`,
            message: isRevoking
              ? `This will revoke ${currentName}'s President Authority for ${page.dataset.academicYearName}.`
              : `This will replace ${currentName} as President Authority for this organization and academic year.`,
            confirmLabel: isRevoking ? 'Revoke authority' : 'Replace designation',
            variant: isRevoking ? 'danger' : undefined,
          });
        } catch (error) {
          console.error('[president-authority] Could not open replacement confirmation:', error);
          setStatus('Could not open the confirmation dialog. Please try again.', true);
          return;
        }
        if (!confirmed) return;
      }

      submitting = true;
      controls.forEach((item) => {
        item.disabled = true;
      });
      page.setAttribute('aria-busy', 'true');
      control.setAttribute('aria-busy', 'true');
      setStatus('');

      try {
        const isRevoking = action === 'revoke';
        const isReplacing = action === 'replace' && Boolean(currentAuthorityId);
        const body = new URLSearchParams();
        if (!isRevoking) {
          body.set('membershipId', control.dataset.membershipId);
          body.set('assignmentId', control.dataset.assignmentId);
          body.set('userId', control.dataset.userId);
        }
        const url = isRevoking
          ? `${page.dataset.presidentAuthorityUrl}/${encodeURIComponent(currentAuthorityId)}/revoke`
          : isReplacing
            ? `${page.dataset.presidentAuthorityUrl}/${encodeURIComponent(currentAuthorityId)}/replace`
            : page.dataset.presidentAuthorityUrl;
        const response = await fetch(url, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'X-CSRF-Token': page.dataset.presidentAuthorityCsrfToken,
          },
          body,
        });
        await readJson(response, isRevoking ? 'revoke President Authority' : 'save President Authority');
        const designation = await refreshDesignation();
        if (isRevoking && designation) {
          throw new Error('The server still reports an active President Authority after revoking.');
        }
        if (!isRevoking && !designation) {
          throw new Error('The server did not return an active President Authority after saving.');
        }
        setStatus(isRevoking
          ? `${control.dataset.userName}'s President Authority was revoked.`
          : `${page.dataset.activePresidentName} is now President Authority for this academic year.`);
      } catch (error) {
        console.error(`[president-authority] Could not ${action} President Authority:`, error);
        try {
          const designation = await refreshDesignation();
          const selectedOfficerIsActive = designation
            && String(designation.membership_id) === control.dataset.membershipId
            && String(designation.assignment_id) === control.dataset.assignmentId
            && String(designation.user_id) === control.dataset.userId;
          if (action === 'revoke' && !designation) {
            setStatus(`${control.dataset.userName}'s President Authority was revoked.`);
            return;
          }
          if (selectedOfficerIsActive) {
            setStatus(`${control.dataset.userName} is now President Authority for this academic year.`);
            return;
          }
        } catch (refreshError) {
          console.error('[president-authority] Could not refresh the active designation:', refreshError);
        }
        setStatus(error.message || 'Could not save President Authority. Please try again.', true);
      } finally {
        submitting = false;
        page.removeAttribute('aria-busy');
        controls.forEach((item) => {
          item.disabled = false;
          item.removeAttribute('aria-busy');
        });
        control.focus();
      }
    });
  });
})();
