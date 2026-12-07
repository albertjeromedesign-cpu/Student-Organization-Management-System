(function () {
  const dropdowns = Array.from(document.querySelectorAll('[data-audit-dropdown]'));
  let openDropdown = null;

  function updateOrganizationFilter(form) {
    const scope = form.querySelector('[data-audit-scope]');
    const organizationFilter = form.querySelector('[data-audit-organization-filter]');
    const organizationSelect = form.querySelector('[data-audit-organization-select]');
    if (!scope || !organizationFilter || !organizationSelect) return;

    const showOrganization = scope.value === 'organization';
    organizationFilter.hidden = !showOrganization;
    organizationSelect.disabled = !showOrganization;
    organizationSelect.required = showOrganization;
  }

  function selectedOption(dropdown) {
    const select = dropdown.querySelector('select');
    return Array.from(dropdown._auditMenu.querySelectorAll('[role="option"]'))
      .find((option) => option.dataset.value === select.value);
  }

  function syncDropdown(dropdown) {
    const select = dropdown.querySelector('select');
    const trigger = dropdown.querySelector('.audit-filter-select__trigger');
    const value = dropdown.querySelector('[data-audit-dropdown-value]');
    const selected = selectedOption(dropdown);
    if (!select || !trigger || !value || !selected) return;

    value.textContent = selected.querySelector('span').textContent;
    dropdown._auditMenu.querySelectorAll('[role="option"]').forEach((option) => {
      const isSelected = option === selected;
      option.setAttribute('aria-selected', String(isSelected));
      option.classList.toggle('is-selected', isSelected);
    });
  }

  function positionMenu(dropdown) {
    if (!dropdown || !openDropdown || openDropdown.dropdown !== dropdown) return;
    const { trigger, menu } = openDropdown;
    const bounds = trigger.getBoundingClientRect();
    const edge = 8;
    const viewportWidth = Math.max(100, window.innerWidth - edge * 2);
    const width = Math.min(Math.max(bounds.width, 220), viewportWidth);
    const left = Math.max(edge, Math.min(bounds.left, window.innerWidth - width - edge));
    const below = window.innerHeight - bounds.bottom - edge;
    const above = bounds.top - edge;

    menu.style.width = `${width}px`;
    menu.style.left = `${left}px`;
    const maxHeight = Math.max(80, Math.min(320, Math.max(below, above)));
    menu.style.maxHeight = `${maxHeight}px`;
    menu.style.top = above > below && below < 240
      ? `${Math.max(edge, bounds.top - maxHeight - 6)}px`
      : `${bounds.bottom + 6}px`;
  }

  function closeDropdown(returnFocus) {
    if (!openDropdown) return;
    const { dropdown, trigger, menu } = openDropdown;
    trigger.setAttribute('aria-expanded', 'false');
    dropdown.classList.remove('is-open');
    menu.hidden = true;
    menu.replaceWith(menu._auditPlaceholder);
    menu.style.top = '';
    menu.style.left = '';
    menu.style.width = '';
    menu.style.maxHeight = '';
    openDropdown = null;
    if (returnFocus) trigger.focus();
  }

  function openMenu(dropdown, focusSelected) {
    if (openDropdown && openDropdown.dropdown === dropdown) return;
    closeDropdown(false);

    const trigger = dropdown.querySelector('.audit-filter-select__trigger');
    const menu = dropdown.querySelector('.audit-filter-select__menu');
    if (!trigger || !menu) return;

    menu.hidden = false;
    menu._auditPlaceholder.replaceWith(menu);
    openDropdown = { dropdown, trigger, menu };
    dropdown.classList.add('is-open');
    trigger.setAttribute('aria-expanded', 'true');
    positionMenu(dropdown);

    const options = Array.from(menu.querySelectorAll('[role="option"]'));
    const selected = selectedOption(dropdown);
    const target = focusSelected ? selected : options[0];
    if (target) target.focus();
  }

  dropdowns.forEach((dropdown) => {
    const trigger = dropdown.querySelector('.audit-filter-select__trigger');
    const menu = dropdown.querySelector('.audit-filter-select__menu');
    const select = dropdown.querySelector('select');
    if (!trigger || !menu || !select) return;

    dropdown._auditMenu = menu;
    menu._auditPlaceholder = document.createComment('audit dropdown menu');
    menu.after(menu._auditPlaceholder);
    syncDropdown(dropdown);
    trigger.addEventListener('click', () => {
      if (openDropdown && openDropdown.dropdown === dropdown) closeDropdown(false);
      else openMenu(dropdown, true);
    });
    trigger.addEventListener('keydown', (event) => {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key)) {
        event.preventDefault();
        openMenu(dropdown, true);
      }
    });
    select.addEventListener('change', () => syncDropdown(dropdown));

    menu.addEventListener('click', (event) => {
      const option = event.target.closest('[role="option"]');
      if (!option) return;
      select.value = option.dataset.value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
      syncDropdown(dropdown);
      closeDropdown(true);
    });

    menu.addEventListener('keydown', (event) => {
      const options = Array.from(menu.querySelectorAll('[role="option"]'));
      const currentIndex = options.indexOf(document.activeElement);
      let nextIndex = currentIndex;

      if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % options.length;
      else if (event.key === 'ArrowUp') nextIndex = (currentIndex - 1 + options.length) % options.length;
      else if (event.key === 'Home') nextIndex = 0;
      else if (event.key === 'End') nextIndex = options.length - 1;
      else if (event.key === 'Escape') {
        event.preventDefault();
        closeDropdown(true);
        return;
      } else if (event.key === 'Tab') {
        event.preventDefault();
        const focusable = Array.from(document.querySelectorAll(
          'button:not([disabled]), input:not([type="hidden"]):not([disabled]), select:not([disabled]), a[href]'
        )).filter((element) => element.classList.contains('audit-filter-select__native') === false
          && element.getClientRects().length > 0);
        const triggerIndex = focusable.indexOf(trigger);
        closeDropdown(false);
        const nextElement = focusable[triggerIndex + (event.shiftKey ? -1 : 1)];
        if (nextElement) nextElement.focus();
        return;
      } else {
        return;
      }

      event.preventDefault();
      options[nextIndex].focus();
    });
  });

  document.querySelectorAll('[data-audit-log-filter-form]').forEach((form) => {
    const scope = form.querySelector('[data-audit-scope]');
    if (scope) scope.addEventListener('change', () => updateOrganizationFilter(form));
    updateOrganizationFilter(form);
  });

  document.addEventListener('pointerdown', (event) => {
    if (!openDropdown) return;
    if (openDropdown.dropdown.contains(event.target) || openDropdown.menu.contains(event.target)) return;
    closeDropdown(false);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDropdown(false);
  });

  window.addEventListener('resize', () => {
    if (openDropdown) positionMenu(openDropdown.dropdown);
  });
  window.addEventListener('scroll', () => {
    if (openDropdown) positionMenu(openDropdown.dropdown);
  }, true);

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-audit-details-toggle]');
    if (!trigger) return;
    const content = document.getElementById(trigger.getAttribute('aria-controls'));
    if (!content) return;
    const expanded = trigger.getAttribute('aria-expanded') === 'true';
    trigger.setAttribute('aria-expanded', String(!expanded));
    trigger.classList.toggle('is-expanded', !expanded);
    content.hidden = expanded;
  });

  document.querySelectorAll('[data-audit-page-size-form] select[name="pageSize"]').forEach((select) => {
    select.addEventListener('change', () => select.form.requestSubmit());
  });
})();
