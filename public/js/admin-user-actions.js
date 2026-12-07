(function () {
  'use strict';

  function userActionMenus() {
    return Array.from(document.querySelectorAll('.user-actions[open]'));
  }

  function closeMenu(details) {
    details.open = false;
    const menu = details.querySelector('.user-actions__menu');
    if (!menu) return;
    menu.removeAttribute('data-fixed');
    menu.style.removeProperty('left');
    menu.style.removeProperty('top');
    menu.style.removeProperty('right');
  }

  function positionMenu(details) {
    const trigger = details.querySelector('.user-actions__trigger');
    const menu = details.querySelector('.user-actions__menu');
    if (!trigger || !menu) {
      console.error('[admin-users] The row action menu is missing its trigger or menu.');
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
    if (!(details instanceof HTMLDetailsElement) || !details.matches('.user-actions')) return;
    if (details.open) positionMenu(details);
    else closeMenu(details);
  }, true);

  document.addEventListener('click', (event) => {
    userActionMenus().forEach((details) => {
      if (!details.contains(event.target)) closeMenu(details);
    });
  });

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const menus = userActionMenus();
    menus.forEach((details) => {
      closeMenu(details);
      details.querySelector('.user-actions__trigger')?.focus();
    });
  });

  window.addEventListener('scroll', () => {
    userActionMenus().forEach(closeMenu);
  }, true);

  window.addEventListener('resize', () => {
    userActionMenus().forEach(closeMenu);
  });
})();
