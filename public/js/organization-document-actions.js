document.addEventListener('DOMContentLoaded', () => {
  const menuEntries = Array.from(document.querySelectorAll('[data-document-menu-toggle]'))
    .map((toggle) => ({
      toggle,
      menu: document.getElementById(toggle.getAttribute('aria-controls')),
    }))
    .filter(({ menu }) => Boolean(menu));
  const yearDialogs = Array.from(document.querySelectorAll('[data-document-year-dialog]'));
  let openMenuEntry = null;

  function positionMenu(entry) {
    const anchor = entry.toggle.getBoundingClientRect();
    entry.menu.style.left = '8px';
    entry.menu.style.top = '8px';
    const bounds = entry.menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(
      anchor.right - bounds.width,
      window.innerWidth - bounds.width - 8,
    ));
    const top = anchor.bottom + bounds.height + 8 <= window.innerHeight
      ? anchor.bottom + 8
      : Math.max(8, anchor.top - bounds.height - 8);
    entry.menu.style.left = `${left}px`;
    entry.menu.style.top = `${top}px`;
  }

  function closeMenu(entry, restoreFocus = false) {
    if (!entry || entry.menu.dataset.open !== 'true') return;
    entry.menu.hidePopover();
    delete entry.menu.dataset.open;
    entry.toggle.setAttribute('aria-expanded', 'false');
    if (openMenuEntry === entry) openMenuEntry = null;
    if (restoreFocus) entry.toggle.focus();
  }

  function openMenu(entry, focusLast = false) {
    if (openMenuEntry === entry) {
      closeMenu(entry);
      return;
    }
    if (openMenuEntry) closeMenu(openMenuEntry);
    if (typeof entry.menu.showPopover !== 'function') {
      console.error('[organization-documents] Action menus require popover support.');
      return;
    }
    try {
      entry.menu.showPopover();
      entry.menu.dataset.open = 'true';
      entry.toggle.setAttribute('aria-expanded', 'true');
      openMenuEntry = entry;
      positionMenu(entry);
      const items = Array.from(entry.menu.querySelectorAll('[role="menuitem"]:not(:disabled)'));
      (focusLast ? items.at(-1) : items[0])?.focus();
    } catch (error) {
      console.error('[organization-documents] Could not open a document action menu.', error);
    }
  }

  menuEntries.forEach((entry) => {
    entry.toggle.addEventListener('click', () => openMenu(entry));
    entry.toggle.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
      event.preventDefault();
      openMenu(entry, event.key === 'ArrowUp');
    });
    entry.menu.addEventListener('click', (event) => {
      const item = event.target.closest('[data-document-menu-action]');
      if (item && !item.hasAttribute('data-document-assign-year')) closeMenu(entry);
    });
    entry.menu.addEventListener('keydown', (event) => {
      const items = Array.from(entry.menu.querySelectorAll('[role="menuitem"]:not(:disabled)'));
      const index = items.indexOf(document.activeElement);
      if (event.key === 'Escape') {
        event.preventDefault();
        closeMenu(entry, true);
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const direction = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = index < 0
          ? (direction > 0 ? 0 : items.length - 1)
          : (index + direction + items.length) % items.length;
        items[nextIndex]?.focus();
      } else if (event.key === 'Home') {
        event.preventDefault();
        items[0]?.focus();
      } else if (event.key === 'End') {
        event.preventDefault();
        items[items.length - 1]?.focus();
      }
    });

    entry.menu.querySelectorAll('[data-document-assign-year]').forEach((button) => {
      button.addEventListener('click', () => {
        closeMenu(entry);
        const dialog = document.getElementById(button.dataset.dialogId);
        const select = dialog?.querySelector('select[name="academicYearId"]');
        const badge = document.getElementById(`document-year-badge-${button.dataset.documentId}`);
        if (!dialog || typeof dialog.showModal !== 'function' || !select) {
          console.error('[organization-documents] The academic year dialog is unavailable.');
          return;
        }
        if (badge?.dataset.academicYearId) select.value = badge.dataset.academicYearId;
        const errorMessage = dialog.querySelector('[data-document-year-error]');
        if (errorMessage) {
          errorMessage.hidden = true;
          errorMessage.textContent = '';
        }
        dialog.showModal();
        select.focus();
      });
    });
  });

  document.addEventListener('pointerdown', (event) => {
    if (
      openMenuEntry
      && !openMenuEntry.menu.contains(event.target)
      && !openMenuEntry.toggle.contains(event.target)
    ) closeMenu(openMenuEntry);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openMenuEntry) closeMenu(openMenuEntry, true);
  });
  document.addEventListener('scroll', () => {
    if (openMenuEntry) closeMenu(openMenuEntry);
  }, true);
  window.addEventListener('resize', () => {
    if (openMenuEntry) positionMenu(openMenuEntry);
  });

  yearDialogs.forEach((dialog) => {
    const form = dialog.querySelector('[data-document-year-form]');
    const select = form?.querySelector('select[name="academicYearId"]');
    const saveButton = form?.querySelector('[data-document-year-save]');
    const errorMessage = dialog.querySelector('[data-document-year-error]');
    const cancelButton = dialog.querySelector('[data-document-year-cancel]');
    if (!form || !select || !saveButton || !errorMessage || !cancelButton) return;

    dialog.addEventListener('close', () => {
      document.getElementById(`document-actions-toggle-${dialog.dataset.documentId}`)?.focus();
    });
    cancelButton.addEventListener('click', () => dialog.close());
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.submitting === 'true') return;

      const documentId = form.dataset.documentId;
      const badge = document.getElementById(`document-year-badge-${documentId}`);
      const feedback = document.querySelector('[data-document-year-feedback]');
      form.dataset.submitting = 'true';
      form.setAttribute('aria-busy', 'true');
      saveButton.disabled = true;
      errorMessage.hidden = true;
      errorMessage.textContent = '';

      try {
        const response = await fetch(form.action, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          },
          body: new URLSearchParams(new FormData(form)).toString(),
        });
        let result = null;
        try {
          result = await response.json();
        } catch {
          result = null;
        }
        if (!response.ok || !result || result.success !== true) {
          throw new Error(result?.message || 'Could not save the academic year. Please try again.');
        }

        const selectedOption = select.selectedOptions[0];
        const academicYearName = selectedOption?.textContent.trim();
        if (!academicYearName || !badge) {
          throw new Error('The saved academic year could not be displayed. Refresh the page to verify it.');
        }
        badge.textContent = academicYearName;
        badge.title = academicYearName;
        badge.dataset.academicYearId = String(result.academicYearId || select.value);
        if (feedback) {
          feedback.textContent = `Academic year updated to ${academicYearName}.`;
          feedback.hidden = false;
        }
        dialog.close();
      } catch (error) {
        errorMessage.textContent = error instanceof Error
          ? error.message
          : 'Could not save the academic year. Please try again.';
        errorMessage.hidden = false;
      } finally {
        delete form.dataset.submitting;
        form.removeAttribute('aria-busy');
        saveButton.disabled = false;
      }
    });
  });
});
