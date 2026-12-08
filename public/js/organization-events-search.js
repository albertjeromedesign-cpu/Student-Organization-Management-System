document.addEventListener('DOMContentLoaded', () => {
  const actionMenuSelector = '.organization-event-actions';

  function openActionMenus() {
    return Array.from(document.querySelectorAll(`${actionMenuSelector}[open]`));
  }

  function closeActionMenu(details, restoreFocus = false) {
    details.open = false;
    const menu = details.querySelector('.organization-event-actions__menu');
    menu?.removeAttribute('data-fixed');
    menu?.style.removeProperty('left');
    menu?.style.removeProperty('top');
    menu?.style.removeProperty('right');
    if (restoreFocus) details.querySelector('.organization-event-actions__trigger')?.focus();
  }

  function positionActionMenu(details) {
    const trigger = details.querySelector('.organization-event-actions__trigger');
    const menu = details.querySelector('.organization-event-actions__menu');
    if (!trigger || !menu) {
      console.error('[organization-events] An event action menu is missing its trigger or menu.');
      return;
    }

    const triggerRect = trigger.getBoundingClientRect();
    menu.setAttribute('data-fixed', '');
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.style.right = 'auto';
    const menuRect = menu.getBoundingClientRect();
    const left = Math.max(8, Math.min(
      triggerRect.right - menuRect.width,
      window.innerWidth - menuRect.width - 8,
    ));
    const below = triggerRect.bottom + 6;
    const top = below + menuRect.height <= window.innerHeight - 8
      ? below
      : Math.max(8, triggerRect.top - menuRect.height - 6);
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  }

  document.addEventListener('toggle', (event) => {
    const details = event.target;
    if (!details?.matches?.(actionMenuSelector)) return;
    if (details.open) {
      openActionMenus()
        .filter((openMenu) => openMenu !== details)
        .forEach((openMenu) => closeActionMenu(openMenu));
      positionActionMenu(details);
    } else {
      closeActionMenu(details);
    }
  }, true);

  document.addEventListener('click', (event) => {
    openActionMenus().forEach((details) => {
      const selectedAction = event.target.closest?.(
        '.organization-event-actions__menu a, .organization-event-actions__menu button',
      );
      if (selectedAction && details.contains(selectedAction)) {
        closeActionMenu(details);
      } else if (!details.contains(event.target)) {
        closeActionMenu(details);
      }
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    openActionMenus().forEach((details) => closeActionMenu(details, true));
  });

  window.addEventListener('scroll', () => {
    openActionMenus().forEach((details) => closeActionMenu(details));
  }, true);

  window.addEventListener('resize', () => {
    openActionMenus().forEach((details) => closeActionMenu(details));
  });

  const form = document.querySelector('[data-organization-events-search]');
  if (!form) return;

  let submitTimer = null;
  const submitForm = () => {
    submitTimer = null;
    if (typeof form.requestSubmit === 'function') form.requestSubmit();
    else form.submit();
  };
  const scheduleSubmit = (delay) => {
    window.clearTimeout(submitTimer);
    submitTimer = window.setTimeout(submitForm, delay);
  };

  form.querySelector('[data-live-search-input]')?.addEventListener('input', () => {
    scheduleSubmit(300);
  });
  form.addEventListener('change', (event) => {
    if (event.target.matches('[data-live-search-filter], [data-live-search-sort]')) {
      scheduleSubmit(0);
    }
  });
  form.addEventListener('click', (event) => {
    if (event.target.closest('[data-live-search-reset]')) {
      window.setTimeout(() => scheduleSubmit(0), 0);
    }
  });
});
