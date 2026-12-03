(function () {
  document.querySelectorAll('[data-workspace-switcher]').forEach(function (root) {
    const button = root.querySelector('[data-workspace-switcher-toggle]');
    const menu = root.querySelector('[data-workspace-switcher-menu]');
    if (!button || !menu) return;

    function positionMenu() {
      if (menu.hidden) return;

      const buttonRect = button.getBoundingClientRect();
      const menuRect = menu.getBoundingClientRect();
      const margin = 12;
      const maxLeft = Math.max(margin, window.innerWidth - menuRect.width - margin);
      let top = buttonRect.bottom + 8;

      if (top + menuRect.height > window.innerHeight - margin) {
        top = buttonRect.top - menuRect.height - 8;
      }

      const maxTop = Math.max(margin, window.innerHeight - menuRect.height - margin);
      menu.style.left = `${Math.max(margin, Math.min(buttonRect.right - menuRect.width, maxLeft))}px`;
      menu.style.top = `${Math.max(margin, Math.min(top, maxTop))}px`;
    }

    function setOpen(open, restoreFocus) {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      if (open) {
        positionMenu();
      } else {
        menu.style.left = '';
        menu.style.top = '';
        if (restoreFocus) button.focus();
      }
    }

    button.addEventListener('click', function () {
      setOpen(menu.hidden);
    });

    menu.addEventListener('click', function (event) {
      if (event.target.closest && event.target.closest('a')) setOpen(false);
    });

    document.addEventListener('pointerdown', function (event) {
      if (!root.contains(event.target)) setOpen(false);
    });

    document.addEventListener('keydown', function (event) {
      if (event.key === 'Escape' && !menu.hidden) setOpen(false, true);
    });

    window.addEventListener('resize', positionMenu);
    window.addEventListener('scroll', positionMenu, true);

    menu.querySelectorAll('[data-workspace-logo]').forEach(function (image) {
      if (image.complete && image.naturalWidth === 0) image.hidden = true;
      image.addEventListener('error', function () {
        image.hidden = true;
      });
    });
  });
})();
