(function initializeOrganizationYearAdmin() {
  const positionMenuEntries = Array.from(document.querySelectorAll('[data-position-menu-toggle]'))
    .map((toggle) => ({
      toggle,
      menu: document.getElementById(toggle.getAttribute('aria-controls')),
    }))
    .filter(({ menu }) => Boolean(menu));
  let openPositionMenu = null;

  function positionActionMenu(entry) {
    const { toggle, menu } = entry;
    const anchor = toggle.getBoundingClientRect();
    menu.style.left = '8px';
    menu.style.top = '8px';
    const bounds = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(
      anchor.right - bounds.width,
      window.innerWidth - bounds.width - 8,
    ));
    const top = anchor.bottom + bounds.height + 8 <= window.innerHeight
      ? anchor.bottom + 8
      : Math.max(8, anchor.top - bounds.height - 8);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  function closePositionMenu(entry, restoreFocus = false) {
    if (!entry || entry.menu.dataset.open !== 'true') return;
    entry.menu.hidePopover();
    delete entry.menu.dataset.open;
    entry.toggle.setAttribute('aria-expanded', 'false');
    if (openPositionMenu === entry) openPositionMenu = null;
    if (restoreFocus) entry.toggle.focus();
  }

  function openPositionMenuFor(entry) {
    if (openPositionMenu === entry) {
      closePositionMenu(entry);
      return;
    }
    if (openPositionMenu) closePositionMenu(openPositionMenu);
    if (typeof entry.menu.showPopover !== 'function') {
      console.error('[organization-directory] Position action menus require popover support.');
      return;
    }
    try {
      entry.menu.showPopover();
      entry.menu.dataset.open = 'true';
      entry.toggle.setAttribute('aria-expanded', 'true');
      openPositionMenu = entry;
      positionActionMenu(entry);
      entry.menu.querySelector('[role="menuitem"]:not(:disabled)')?.focus();
    } catch (error) {
      console.error('[organization-directory] Could not open a position action menu.', error);
    }
  }

  positionMenuEntries.forEach((entry) => {
    entry.toggle.addEventListener('click', () => openPositionMenuFor(entry));
    entry.toggle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openPositionMenuFor(entry);
    });
    entry.menu.addEventListener('click', (event) => {
      if (event.target.closest('[data-position-menu-action]')) closePositionMenu(entry);
    });
    entry.menu.addEventListener('keydown', (event) => {
      const items = Array.from(entry.menu.querySelectorAll('[role="menuitem"]:not(:disabled)'));
      const index = items.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        closePositionMenu(entry, true);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        items[(index + direction + items.length) % items.length]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    });
  });

  document.addEventListener('pointerdown', (event) => {
    if (
      openPositionMenu
      && !openPositionMenu.menu.contains(event.target)
      && !openPositionMenu.toggle.contains(event.target)
    ) closePositionMenu(openPositionMenu);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openPositionMenu) closePositionMenu(openPositionMenu, true);
  });
  window.addEventListener('resize', () => {
    if (openPositionMenu) positionActionMenu(openPositionMenu);
  });
  document.addEventListener('scroll', () => {
    if (openPositionMenu) positionActionMenu(openPositionMenu);
  }, true);

  const addPositionButtons = document.querySelectorAll('[data-open-add-position-dialog]');
  addPositionButtons.forEach((button) => {
    const dialog = document.getElementById(button.dataset.openAddPositionDialog);
    const form = dialog?.querySelector('[data-add-position-form]');
    const cancelButton = form?.querySelector('[data-cancel-add-position]');
    const submitButton = form?.querySelector('[data-save-add-position]');
    const closeButtons = dialog?.querySelectorAll('[data-close-add-position-dialog]');
    if (!dialog || typeof dialog.showModal !== 'function' || !form
      || !cancelButton || !submitButton || !closeButtons?.length) {
      console.error('[organization-directory] The Add Position dialog controls are unavailable.');
      return;
    }

    const closeDialog = () => {
      if (form.dataset.submitting !== 'true') dialog.close();
    };

    dialog.addEventListener('close', () => {
      if (form.dataset.submitting !== 'true') {
        form.reset();
        submitButton.disabled = false;
        cancelButton.disabled = false;
        closeButtons.forEach((closeButton) => {
          closeButton.disabled = false;
        });
        submitButton.removeAttribute('aria-busy');
      }
      button.focus();
    });
    dialog.addEventListener('cancel', (event) => {
      if (form.dataset.submitting === 'true') event.preventDefault();
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog();
    });
    button.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
      dialog.querySelector('input[name="title"]')?.focus();
    });
    cancelButton.addEventListener('click', closeDialog);
    closeButtons.forEach((closeButton) => {
      closeButton.addEventListener('click', closeDialog);
    });
    form.addEventListener('submit', (event) => {
      if (form.dataset.submitting === 'true') {
        event.preventDefault();
        return;
      }
      form.dataset.submitting = 'true';
      submitButton.disabled = true;
      cancelButton.disabled = true;
      closeButtons.forEach((closeButton) => {
        closeButton.disabled = true;
      });
      submitButton.setAttribute('aria-busy', 'true');
    });
  });

  const addMemberButtons = document.querySelectorAll('[data-open-add-member-dialog]');
  addMemberButtons.forEach((button) => {
    const dialog = document.getElementById(button.dataset.openAddMemberDialog);
    const form = dialog?.querySelector('[data-add-member-form]');
    const search = dialog?.querySelector('[data-add-member-search]');
    const input = dialog?.querySelector('[data-add-member-search-input]');
    const results = dialog?.querySelector('[data-add-member-results]');
    const selectedId = dialog?.querySelector('[data-add-member-user-id]');
    const status = dialog?.querySelector('[data-add-member-status]');
    const submitButton = dialog?.querySelector('[data-submit-add-member]');
    const cancelButton = dialog?.querySelector('[data-cancel-add-member]');
    const closeButton = dialog?.querySelector('[data-close-add-member-dialog]');
    const positionSelect = dialog?.querySelector('[data-add-member-position]');
    const positionStatus = dialog?.querySelector('[data-add-member-position-status]');
    if (!dialog || typeof dialog.showModal !== 'function' || !form || !search || !input
      || !results || !selectedId || !status || !submitButton || !cancelButton || !closeButton) {
      return;
    }

    let debounceTimer = null;
    let activeRequest = null;
    let accounts = [];
    let activeIndex = -1;

    const closeResults = () => {
      results.hidden = true;
      results.replaceChildren();
      activeIndex = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };

    const showResultsMessage = (message) => {
      results.replaceChildren();
      const item = document.createElement('div');
      item.className = 'organization-year-admin__add-member-result-message';
      item.setAttribute('role', 'status');
      item.textContent = message;
      results.append(item);
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };

    const selectAccount = (account) => {
      selectedId.value = account.id;
      input.value = account.fullName;
      input.setCustomValidity('');
      submitButton.disabled = false;
      status.textContent = [
        account.studentNumber ? `Student number: ${account.studentNumber}` : '',
        account.departmentName || '',
      ].filter(Boolean).join(' · ');
      closeResults();
    };

    const renderAccounts = (items) => {
      accounts = Array.isArray(items) ? items : [];
      activeIndex = -1;
      results.replaceChildren();
      if (!accounts.length) {
        showResultsMessage('No eligible students found.');
        return;
      }
      accounts.forEach((account, index) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.id = `add-member-student-option-${index}`;
        option.className = 'organization-year-admin__add-member-result';
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        const name = document.createElement('strong');
        name.textContent = account.fullName;
        const details = document.createElement('span');
        details.textContent = [
          account.studentNumber || '',
          account.departmentName || '',
        ].filter(Boolean).join(' · ');
        option.append(name, details);
        option.addEventListener('mousedown', (event) => event.preventDefault());
        option.addEventListener('click', () => selectAccount(account));
        results.append(option);
      });
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };

    const searchAccounts = async (term) => {
      if (activeRequest) activeRequest.abort();
      const request = new AbortController();
      activeRequest = request;
      showResultsMessage('Searching students…');
      try {
        const response = await fetch(`${search.dataset.searchUrl}?q=${encodeURIComponent(term)}`, {
          headers: { Accept: 'application/json' },
          signal: request.signal,
        });
        const payload = await response.json();
        if (activeRequest !== request) return;
        if (!response.ok) throw new Error(payload.message || 'Student search failed.');
        renderAccounts(payload.accounts);
      } catch (error) {
        if (error.name === 'AbortError' || activeRequest !== request) return;
        showResultsMessage(error.message || 'Student search failed. Try again.');
      }
    };

    input.addEventListener('input', () => {
      selectedId.value = '';
      submitButton.disabled = true;
      status.textContent = '';
      input.setCustomValidity('');
      if (activeRequest) activeRequest.abort();
      window.clearTimeout(debounceTimer);
      const term = input.value.trim();
      if (term.length < 2) {
        closeResults();
        return;
      }
      debounceTimer = window.setTimeout(() => searchAccounts(term), 250);
    });

    input.addEventListener('keydown', (event) => {
      const options = Array.from(results.querySelectorAll('[role="option"]'));
      if (event.key === 'ArrowDown' && options.length) {
        event.preventDefault();
        activeIndex = Math.min(activeIndex + 1, options.length - 1);
      } else if (event.key === 'ArrowUp' && options.length) {
        event.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
      } else if (event.key === 'Enter' && activeIndex >= 0 && accounts[activeIndex]) {
        event.preventDefault();
        selectAccount(accounts[activeIndex]);
        return;
      } else if (event.key === 'Escape') {
        closeResults();
        return;
      } else {
        return;
      }
      options.forEach((option, index) => {
        const active = index === activeIndex;
        option.setAttribute('aria-selected', String(active));
        if (active) {
          input.setAttribute('aria-activedescendant', option.id);
          option.scrollIntoView({ block: 'nearest' });
        }
      });
    });

    positionSelect?.addEventListener('change', () => {
      const selected = positionSelect.options[positionSelect.selectedIndex];
      if (positionStatus) positionStatus.textContent = positionSelect.value ? selected.textContent : '—';
    });

    const closeDialog = () => {
      if (form.dataset.submitting !== 'true') dialog.close();
    };

    button.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
      input.focus();
    });
    cancelButton.addEventListener('click', closeDialog);
    closeButton.addEventListener('click', closeDialog);
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog();
    });
    dialog.addEventListener('cancel', (event) => {
      if (form.dataset.submitting === 'true') event.preventDefault();
    });
    dialog.addEventListener('close', () => {
      if (form.dataset.submitting !== 'true') {
        form.reset();
        selectedId.value = '';
        submitButton.disabled = true;
        status.textContent = '';
        closeResults();
        if (positionStatus) positionStatus.textContent = '—';
      }
      button.focus();
    });
    form.addEventListener('submit', (event) => {
      if (!selectedId.value) {
        event.preventDefault();
        input.setCustomValidity('Select a student from the search results.');
        input.reportValidity();
        input.focus();
        return;
      }
      if (form.dataset.submitting === 'true') {
        event.preventDefault();
        return;
      }
      form.dataset.submitting = 'true';
      submitButton.disabled = true;
      cancelButton.disabled = true;
      closeButton.disabled = true;
      submitButton.setAttribute('aria-busy', 'true');
    });
  });

  const positionDialogButtons = document.querySelectorAll('[data-open-position-dialog]');
  positionDialogButtons.forEach((button) => {
    const dialog = document.getElementById(button.dataset.openPositionDialog);
    if (!dialog || typeof dialog.showModal !== 'function') {
      console.error('[organization-directory] The position edit dialog is unavailable.');
      return;
    }

    dialog.addEventListener('close', () => button.focus());
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
    button.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
      dialog.querySelector('input[name="title"]')?.focus();
    });
    dialog.querySelectorAll('[data-close-position-dialog]').forEach((closeButton) => {
      closeButton.addEventListener('click', () => dialog.close());
    });
  });

  const officerDialogButtons = document.querySelectorAll('[data-open-officer-dialog]');
  officerDialogButtons.forEach((button) => {
    const dialog = document.getElementById(button.dataset.openOfficerDialog);
    if (!dialog || typeof dialog.showModal !== 'function') {
      console.error('[organization-directory] The officer assignment dialog is unavailable.');
      return;
    }

    dialog.addEventListener('close', () => {
      const form = dialog.querySelector('[data-position-assignment]');
      const input = dialog.querySelector('[data-assignee-search]');
      const feedback = dialog.querySelector('[data-assignee-feedback]');
      const popupId = input?.getAttribute('aria-controls');
      const popup = popupId ? document.getElementById(popupId) : null;
      form?.reset();
      input?.setCustomValidity('');
      input?.setAttribute('aria-expanded', 'false');
      if (feedback) feedback.textContent = '';
      if (popup) popup.hidden = true;
    });
    button.addEventListener('click', () => {
      if (!dialog.open) dialog.showModal();
    });
    dialog.querySelectorAll('[data-close-officer-dialog]').forEach((closeButton) => {
      closeButton.addEventListener('click', () => {
        dialog.close();
        button.focus();
      });
    });
  });

  const pickers = document.querySelectorAll('[data-member-picker]');
  pickers.forEach((picker) => {
    const form = picker.closest('form');
    const input = picker.querySelector('[data-assignee-search]');
    const selectedId = picker.querySelector('[data-assignee-id]');
    const feedback = picker.querySelector('[data-assignee-feedback]');
    const popup = picker.querySelector('[role="listbox"]');
    const noResults = popup?.querySelector('[data-member-no-results]');
    if (!form || !input || !selectedId || !popup || !document.body) return;

    const options = Array.from(popup.querySelectorAll('[data-member-option]'));
    let matches = [];
    let activeIndex = -1;
    const dialog = picker.closest('dialog');
    (dialog || document.body).appendChild(popup);

    function positionPopup() {
      if (popup.hidden) return;
      const bounds = input.getBoundingClientRect();
      const width = Math.min(bounds.width, window.innerWidth - 16);
      const left = Math.max(8, Math.min(bounds.left, window.innerWidth - width - 8));
      const roomBelow = window.innerHeight - bounds.bottom;
      const placeAbove = roomBelow < 220 && bounds.top > roomBelow;
      popup.style.left = `${left}px`;
      popup.style.width = `${width}px`;
      popup.style.maxHeight = `${Math.max(100, Math.min(240, placeAbove ? bounds.top - 8 : roomBelow - 8))}px`;
      popup.style.top = placeAbove
        ? `${Math.max(8, bounds.top - popup.offsetHeight - 4)}px`
        : `${bounds.bottom + 4}px`;
    }

    function setOpen(isOpen) {
      popup.hidden = !isOpen;
      input.setAttribute('aria-expanded', String(isOpen));
      if (isOpen) positionPopup();
      else {
        activeIndex = -1;
        input.removeAttribute('aria-activedescendant');
        options.forEach((option) => {
          option.setAttribute('aria-selected', 'false');
          option.classList.remove('organization-year-admin__member-suggestion--active');
        });
      }
    }

    function resetPicker() {
      matches = [];
      options.forEach((option) => {
        option.hidden = true;
        option.setAttribute('aria-selected', 'false');
        option.classList.remove('organization-year-admin__member-suggestion--active');
      });
      if (noResults) noResults.hidden = true;
      setOpen(false);
    }

    function setActive(index) {
      activeIndex = index;
      matches.forEach((option, optionIndex) => {
        const isActive = optionIndex === activeIndex;
        option.setAttribute('aria-selected', String(isActive));
        option.classList.toggle('organization-year-admin__member-suggestion--active', isActive);
      });
      if (matches[activeIndex]) {
        input.setAttribute('aria-activedescendant', matches[activeIndex].id);
        matches[activeIndex].scrollIntoView?.({ block: 'nearest' });
      } else {
        input.removeAttribute('aria-activedescendant');
      }
    }

    function filterOptions(clearSelection = true) {
      const query = input.value.trim().toLocaleLowerCase();
      if (clearSelection) {
        selectedId.value = '';
        input.setCustomValidity('');
        if (feedback) feedback.textContent = '';
      }
      matches = query
        ? options.filter((option) => option.dataset.userName.toLocaleLowerCase().includes(query))
        : [];
      options.forEach((option) => {
        option.hidden = !matches.includes(option);
        option.setAttribute('aria-selected', 'false');
        option.classList.remove('organization-year-admin__member-suggestion--active');
      });
      if (noResults) noResults.hidden = !query || matches.length > 0;
      setActive(-1);
      setOpen(Boolean(query));
    }

    function selectOption(option) {
      input.value = option.dataset.userName;
      selectedId.value = option.dataset.userId;
      input.setCustomValidity('');
      if (feedback) feedback.textContent = `${option.dataset.userName} selected.`;
      setOpen(false);
    }

    resetPicker();
    dialog?.addEventListener('close', resetPicker);
    input.addEventListener('click', () => setOpen(true));
    input.addEventListener('input', filterOptions);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && matches.length) {
        event.preventDefault();
        setOpen(true);
        setActive((activeIndex + 1) % matches.length);
      } else if (event.key === 'ArrowUp' && matches.length) {
        event.preventDefault();
        setOpen(true);
        setActive(activeIndex <= 0 ? matches.length - 1 : activeIndex - 1);
      } else if (event.key === 'Enter' && !popup.hidden && matches.length) {
        event.preventDefault();
        selectOption(matches[activeIndex < 0 ? 0 : activeIndex]);
      } else if (event.key === 'Escape' && !popup.hidden) {
        event.preventDefault();
        setOpen(false);
      }
    });
    popup.addEventListener('click', (event) => {
      const option = event.target.closest('[data-member-option]');
      if (option && matches.includes(option)) selectOption(option);
    });
    document.addEventListener('pointerdown', (event) => {
      if (!picker.contains(event.target) && !popup.contains(event.target)) setOpen(false);
    });
    document.addEventListener('scroll', positionPopup, true);
    window.addEventListener('resize', positionPopup);
    form.addEventListener('submit', (event) => {
      const selectedOption = options.find((option) => option.dataset.userId === selectedId.value);
      if (selectedOption) return;
      event.preventDefault();
      input.setCustomValidity('Select a student from the suggestions.');
      input.reportValidity();
      input.focus();
    });
  });

  const createYearButtons = document.querySelectorAll('[data-open-create-year-dialog]');
  createYearButtons.forEach((button) => {
    const dialog = document.getElementById(button.dataset.openCreateYearDialog);
    const actionsMenu = button.closest?.('details');
    const form = dialog?.querySelector('[data-create-academic-year-form]');
    const submitButton = form?.querySelector('[data-submit-create-year]');
    const cancelButton = form?.querySelector('[data-cancel-create-year-dialog]');
    const closeButtons = dialog?.querySelectorAll('[data-close-create-year-dialog]');
    if (!dialog || typeof dialog.showModal !== 'function' || !form
      || !submitButton || !cancelButton || !closeButtons?.length) {
      console.error('[organization-directory] The Create Academic Year dialog controls are unavailable.');
      return;
    }

    const closeDialog = () => {
      if (form.dataset.submitting !== 'true') dialog.close();
    };
    dialog.addEventListener('close', () => {
      if (form.dataset.submitting !== 'true') {
        form.reset();
        submitButton.disabled = false;
        cancelButton.disabled = false;
        closeButtons.forEach((closeButton) => {
          closeButton.disabled = false;
        });
        submitButton.removeAttribute('aria-busy');
      }
      (actionsMenu?.querySelector('summary') || button).focus();
    });
    dialog.addEventListener('cancel', (event) => {
      if (form.dataset.submitting === 'true') event.preventDefault();
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) closeDialog();
    });
    button.addEventListener('click', () => {
      actionsMenu?.removeAttribute('open');
      if (!dialog.open) dialog.showModal();
      dialog.querySelector('input[name="startYear"]')?.focus();
    });
    cancelButton.addEventListener('click', closeDialog);
    closeButtons.forEach((closeButton) => {
      closeButton.addEventListener('click', closeDialog);
    });
    form.addEventListener('submit', (event) => {
      if (form.dataset.submitting === 'true') {
        event.preventDefault();
        return;
      }
      form.dataset.submitting = 'true';
      submitButton.disabled = true;
      cancelButton.disabled = true;
      closeButtons.forEach((closeButton) => {
        closeButton.disabled = true;
      });
      submitButton.setAttribute('aria-busy', 'true');
    });
  });

  const academicYearDeleteButtons = document.querySelectorAll('[data-academic-year-delete]');
  academicYearDeleteButtons.forEach((button) => {
    button.addEventListener('click', async (event) => {
      event.preventDefault();
      if (button.disabled) return;

      const academicYearName = button.dataset.academicYearName || 'this academic year';
      const organizationName = button.dataset.organizationName || 'this organization';
      const panel = button.closest('.panel');
      const status = panel?.querySelector('[data-academic-year-delete-status]')
        || document.querySelector?.('[data-academic-year-delete-status]');
      const isMemberYear = Boolean(button.closest('[data-member-year-toolbar]'));
      const setDeleteStatus = (message, isError = false) => {
        if (!status) return;
        status.hidden = !message;
        status.textContent = message;
        status.classList.toggle('organization-year-admin__reorder-status--error', isError);
      };
      if (!window.OrbitConfirm || typeof window.OrbitConfirm.confirm !== 'function') {
        setDeleteStatus('Could not open the confirmation dialog. Please refresh the page and try again.', true);
        return;
      }

      let confirmed;
      try {
        confirmed = await window.OrbitConfirm.confirm({
          context: 'Delete academic year',
          title: `Delete ${academicYearName}?`,
          message: `This will remove ${academicYearName} from ${organizationName}. Active academic years cannot be deleted. Years with position definitions, member assignments, historical records, or other dependent references cannot be deleted; archive them to preserve their history.`,
          confirmLabel: 'Delete Academic Year',
          variant: 'danger',
        });
      } catch (error) {
        console.error('[organization-directory] Could not open academic-year deletion confirmation:', error);
        setDeleteStatus('Could not open the confirmation dialog. Please try again.', true);
        return;
      }
      if (!confirmed) return;

      button.closest('details')?.removeAttribute('open');
      const row = button.closest('[data-academic-year-row]');
      if (!row && !isMemberYear) return;
      const controls = panel?.querySelectorAll('[data-academic-year-delete]') || [button];
      controls.forEach((control) => {
        control.disabled = true;
      });
      panel?.setAttribute('aria-busy', 'true');
      button.setAttribute('aria-busy', 'true');

      try {
        const response = await fetch(button.dataset.deleteUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'X-CSRF-Token': button.dataset.csrfToken,
          },
        });
        const contentType = response.headers.get('content-type') || '';
        const result = contentType.includes('application/json') ? await response.json() : {};
        if (!response.ok || !result.success) {
          throw new Error(result.message || `Could not delete academic year (HTTP ${response.status}).`);
        }

        if (row) {
          row.remove();
          const list = panel?.querySelector('[data-academic-year-list]');
          if (list && !list.querySelector('[data-academic-year-row]')) {
            const table = panel.querySelector('[data-academic-year-table]');
            const emptyState = panel.querySelector('[data-academic-year-empty-state]');
            if (table) table.hidden = true;
            if (emptyState) emptyState.hidden = false;
          }
        }
        setDeleteStatus(result.message || `School year ${academicYearName} was deleted from ${organizationName}.`);
        if (isMemberYear && button.dataset.deleteReturnUrl) {
          window.location.assign(button.dataset.deleteReturnUrl);
        }
      } catch (error) {
        console.error('[organization-directory] Academic-year deletion failed:', error);
        setDeleteStatus(error.message || 'Could not delete academic year. Please try again.', true);
      } finally {
        panel?.removeAttribute('aria-busy');
        controls.forEach((control) => {
          control.disabled = false;
        });
        button.removeAttribute('aria-busy');
      }
    });
  });

  const positionManagement = document.querySelector?.('[data-position-management]');
  const positionSearch = positionManagement?.querySelector('[data-position-search]');
  const searchEmptyRow = positionManagement?.querySelector('[data-position-search-empty]');
  const getPositionRows = () => Array.from(
    positionManagement?.querySelectorAll('[data-position-row]') || []
  );
  const getUnassignedMemberRows = () => Array.from(
    positionManagement?.querySelectorAll('[data-unassigned-member-row]') || []
  );

  function applyPositionSearch() {
    if (!positionSearch || !searchEmptyRow) return;
    const query = positionSearch.value.trim().toLocaleLowerCase();
    const rows = [...getPositionRows(), ...getUnassignedMemberRows()];
    let visibleCount = 0;

    rows.forEach((row) => {
      const searchText = row.dataset.memberName !== undefined
        ? `${row.dataset.memberName || ''} ${row.dataset.memberEmail || ''}`.toLocaleLowerCase()
        : `${row.dataset.positionTitle || ''} ${row.dataset.officerName || ''}`.toLocaleLowerCase();
      const matches = searchText.includes(query);
      row.hidden = !matches;
      if (matches) visibleCount += 1;
      if (!matches) {
        const menuEntry = positionMenuEntries.find(({ toggle }) => (
          toggle.closest('[data-position-row], [data-unassigned-member-row]') === row
        ));
        if (menuEntry && openPositionMenu === menuEntry) closePositionMenu(menuEntry);
      }
    });

    searchEmptyRow.hidden = rows.length === 0 || visibleCount > 0;
  }

  positionSearch?.addEventListener('input', applyPositionSearch);
  applyPositionSearch();

  const lists = document.querySelectorAll('[data-position-list]');
  if (!lists.length) return;

  lists.forEach((list) => {
  const status = list.closest('.panel')?.querySelector('[data-position-reorder-status]')
    || list.closest('.page-admin-organization-members')?.querySelector('[data-position-reorder-status]');
  if (!status) return;
  const animatedRows = list.matches('tbody') ? list.querySelectorAll('[data-position-row]') : [];
  if (animatedRows.length && !list.dataset.positionAnimationInitialized) {
    list.dataset.positionAnimationInitialized = 'true';
    animatedRows.forEach((row) => row.classList.add('organization-year-admin__position-card'));
  }
  const getRows = () => Array.from(list.querySelectorAll('[data-position-row]'));
  let dragState = null;
  let saving = false;

  function setStatus(message, isError = false) {
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle('organization-year-admin__reorder-status--error', isError);
  }

  function restoreRows(rows) {
    animateLayout(() => rows.forEach((row) => list.appendChild(row)));
  }

  function animateLayout(change, excludedRow = null) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      change();
      return;
    }
    const previousRects = new Map(
      getRows()
        .filter((row) => row !== excludedRow)
        .map((row) => [row, row.getBoundingClientRect()])
    );
    change();
    const movedRows = [];
    previousRects.forEach((previousRect, row) => {
      const nextRect = row.getBoundingClientRect();
      const deltaX = previousRect.left - nextRect.left;
      const deltaY = previousRect.top - nextRect.top;
      if (!deltaX && !deltaY) return;
      row.style.transition = 'none';
      row.style.transform = `translate(${deltaX}px, ${deltaY}px)`;
      movedRows.push(row);
    });
    if (!movedRows.length) return;
    list.getBoundingClientRect();
    requestAnimationFrame(() => {
      movedRows.forEach((row) => {
        row.style.transition = '';
        row.style.transform = '';
      });
    });
  }

  function settleRow(row) {
    row.classList.remove('organization-year-admin__position-card--placeholder');
  }

  function createDragOverlay(row) {
    const bounds = row.getBoundingClientRect();
    const overlay = document.createElement('div');
    overlay.className = 'organization-year-admin__position-drag-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.width = `${bounds.width}px`;
    overlay.style.height = `${bounds.height}px`;
    overlay.style.left = `${bounds.left}px`;
    overlay.style.top = `${bounds.top}px`;
    const cellWidths = Array.from(row.cells, (cell) => cell.getBoundingClientRect().width);
    const gridScale = (bounds.width - 2) / cellWidths.reduce((total, width) => total + width, 0);
    overlay.style.gridTemplateColumns = cellWidths
      .map((width) => `${width * gridScale}px`)
      .join(' ');

    Array.from(row.cells).forEach((cell) => {
      const clone = cell.cloneNode(true);
      clone.removeAttribute('id');
      clone.style.display = 'block';
      clone.style.minWidth = '0';
      clone.style.boxSizing = 'border-box';
      overlay.appendChild(clone);
    });

    document.body.appendChild(overlay);
    row.classList.add('organization-year-admin__position-card--placeholder');
    requestAnimationFrame(() => {
      overlay.classList.add('organization-year-admin__position-drag-overlay--active');
    });
    return overlay;
  }

  function moveDragOverlay(state, pointerEvent) {
    if (!state.overlay) return;
    state.overlay.style.left = `${pointerEvent.clientX - state.pointerOffsetX}px`;
    state.overlay.style.top = `${pointerEvent.clientY - state.pointerOffsetY}px`;
  }

  function dropDragOverlay(state) {
    const overlay = state.overlay;
    if (!overlay) {
      settleRow(state.row);
      return Promise.resolve();
    }

    state.row.classList.remove('organization-year-admin__position-card--placeholder');
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      overlay.remove();
      settleRow(state.row);
      return Promise.resolve();
    }
    const bounds = state.row.getBoundingClientRect();
    overlay.classList.remove('organization-year-admin__position-drag-overlay--active');
    overlay.classList.add('organization-year-admin__position-drag-overlay--settling');
    overlay.getBoundingClientRect();
    overlay.style.left = `${bounds.left}px`;
    overlay.style.top = `${bounds.top}px`;
    overlay.style.width = `${bounds.width}px`;
    overlay.style.height = `${bounds.height}px`;

    return new Promise((resolve) => {
      let finished = false;
      const finish = () => {
        if (finished) return;
        finished = true;
        overlay.remove();
        settleRow(state.row);
        resolve();
      };
      overlay.addEventListener('transitionend', (event) => {
        if (event.target === overlay && event.propertyName === 'top') finish();
      }, { once: true });
      setTimeout(finish, 240);
    });
  }

  async function saveOrder(previousRows) {
    const rows = getRows();
    if (rows.every((row, index) => row === previousRows[index])) return;

    saving = true;
    list.setAttribute('aria-busy', 'true');
    list.querySelectorAll('[data-position-drag-handle]').forEach((handle) => {
      handle.disabled = true;
    });
    try {
      const response = await fetch(list.dataset.reorderUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'X-CSRF-Token': list.dataset.csrfToken,
        },
        body: JSON.stringify({
          [list.dataset.orderKey]: rows.map((row) => row.dataset.positionId),
        }),
      });
      const contentType = response.headers.get('content-type') || '';
      const result = contentType.includes('application/json') ? await response.json() : {};
      if (!response.ok) {
        throw new Error(result.message || `Could not save position order (HTTP ${response.status}).`);
      }
      if (!contentType.includes('application/json')) {
        throw new Error('The server returned an unexpected response while saving position order.');
      }
      setStatus('Position order saved.');
    } catch (error) {
      restoreRows(previousRows);
      setStatus(error.message || 'The new position order could not be saved.', true);
    } finally {
      list.removeAttribute('aria-busy');
      list.querySelectorAll('[data-position-drag-handle]').forEach((handle) => {
        handle.disabled = false;
      });
      saving = false;
    }
  }

  function showEmptyList() {
    if (list.dataset.deleteKind === 'template') {
      const table = list.closest('.table-scroll');
      const emptyState = list.closest('.panel')?.querySelector('[data-position-empty-state]');
      if (table) table.hidden = true;
      if (emptyState) emptyState.hidden = false;
      return;
    }
    const emptyRow = document.createElement('tr');
    emptyRow.dataset.positionEmptyRow = '';
    emptyRow.dataset.adaptivePaginationEmpty = '';
    const cell = document.createElement('td');
    cell.colSpan = Number(list.dataset.emptyColspan) || 4;
    cell.className = 'empty-cell';
    cell.textContent = list.dataset.emptyMessage || 'No positions are available.';
    emptyRow.appendChild(cell);
    list.appendChild(emptyRow);
  }

  list.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-position-delete]');
    if (!button || saving || button.disabled) return;
    event.preventDefault();

    const positionName = button.dataset.positionName || 'this position';
    const isTemplate = button.dataset.deleteKind === 'template';
    if (!window.OrbitConfirm || typeof window.OrbitConfirm.confirm !== 'function') {
      setStatus('Could not open the confirmation dialog. Please refresh the page and try again.', true);
      return;
    }

    let confirmed;
    try {
      confirmed = await window.OrbitConfirm.confirm({
        context: isTemplate ? 'Delete position template' : 'Delete academic-year position',
        title: `Delete ${positionName}?`,
        message: isTemplate
          ? `Remove ${positionName} from this organization’s default template? Existing academic years and assignments will not be changed.`
          : `Remove ${positionName} from this academic year? Positions with an existing member or officer assignment cannot be deleted; unassign or reassign the member, or archive the position instead.`,
        confirmLabel: 'Delete position',
        variant: 'danger',
      });
    } catch (error) {
      console.error('[organization-directory] Could not open position deletion confirmation:', error);
      setStatus('Could not open the confirmation dialog. Please try again.', true);
      return;
    }
    if (!confirmed) return;

    const row = button.closest('[data-position-row]');
    if (!row) return;
    saving = true;
    list.setAttribute('aria-busy', 'true');
    list.querySelectorAll('[data-position-drag-handle], [data-position-delete]').forEach((control) => {
      control.disabled = true;
    });
    button.setAttribute('aria-busy', 'true');

    try {
      const response = await fetch(button.dataset.deleteUrl, {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Accept: 'application/json',
          'X-CSRF-Token': list.dataset.csrfToken,
        },
      });
      const contentType = response.headers.get('content-type') || '';
      const result = contentType.includes('application/json') ? await response.json() : {};
      if (!response.ok || !result.success) {
        throw new Error(result.message || `Could not delete position (HTTP ${response.status}).`);
      }

      animateLayout(() => row.remove());
      if (!getRows().length) showEmptyList();
      setStatus(result.message || `${positionName} was deleted.`);
    } catch (error) {
      console.error('[organization-directory] Position deletion failed:', error);
      setStatus(error.message || 'Could not delete position. Please try again.', true);
    } finally {
      list.removeAttribute('aria-busy');
      list.querySelectorAll('[data-position-drag-handle], [data-position-delete]').forEach((control) => {
        control.disabled = false;
      });
      saving = false;
    }
  });

  function moveRowBy(row, direction) {
    const rows = getRows();
    const rowIndex = rows.indexOf(row);
    const target = rows[rowIndex + direction];
    if (!target) return false;
    animateLayout(() => {
      if (direction < 0) list.insertBefore(row, target);
      else list.insertBefore(target, row);
    }, row);
    return true;
  }

  list.addEventListener('pointerdown', (event) => {
    const handle = event.target.closest('[data-position-drag-handle]');
    if (!handle || saving || !event.isPrimary || (event.button !== undefined && event.button !== 0)) return;
    const row = handle.closest('[data-position-row]');
    if (!row) return;
    const bounds = row.getBoundingClientRect();
    dragState = {
      handle,
      row,
      pointerId: event.pointerId,
      startY: event.clientY,
      startX: event.clientX,
      pointerOffsetX: event.clientX - bounds.left,
      pointerOffsetY: event.clientY - bounds.top,
      previousRows: getRows(),
      dragging: false,
      overlay: null,
    };
    handle.focus();
    try {
      handle.setPointerCapture(event.pointerId);
    } catch (error) {
      settleRow(dragState.row);
      dragState = null;
      return;
    }
  });

  list.addEventListener('pointermove', (event) => {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    if (!dragState.dragging && Math.hypot(
      event.clientX - dragState.startX,
      event.clientY - dragState.startY
    ) < 5) return;
    dragState.dragging = true;
    event.preventDefault();
    if (!dragState.overlay) dragState.overlay = createDragOverlay(dragState.row);
    moveDragOverlay(dragState, event);
    const candidates = getRows().filter((row) => row !== dragState.row);
    for (const candidate of candidates) {
      const bounds = candidate.getBoundingClientRect();
      const midpoint = bounds.top + bounds.height / 2;
      if (event.clientY < midpoint) {
        if (dragState.row.nextElementSibling !== candidate) {
          animateLayout(() => list.insertBefore(dragState.row, candidate), dragState.row);
        }
        return;
      }
    }
    if (list.lastElementChild !== dragState.row) {
      animateLayout(() => list.appendChild(dragState.row), dragState.row);
    }
  });

  async function finishDrag(event, cancelled = false) {
    if (!dragState || event.pointerId !== dragState.pointerId) return;
    const state = dragState;
    dragState = null;
    if (cancelled) {
      restoreRows(state.previousRows);
      await dropDragOverlay(state);
      return;
    }
    if (!state.dragging) {
      settleRow(state.row);
      return;
    }
    await dropDragOverlay(state);
    await saveOrder(state.previousRows);
  }

  list.addEventListener('pointerup', (event) => finishDrag(event));
  list.addEventListener('pointercancel', (event) => finishDrag(event, true));

  list.addEventListener('keydown', async (event) => {
    const handle = event.target.closest('[data-position-drag-handle]');
    if (!handle || saving || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    const row = handle.closest('[data-position-row]');
    if (!row) return;
    event.preventDefault();
    const previousRows = getRows();
    const moved = moveRowBy(row, event.key === 'ArrowUp' ? -1 : 1);
    if (moved) {
      await saveOrder(previousRows);
      handle.focus();
    }
  });
  });
})();
