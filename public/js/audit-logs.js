(function () {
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

  document.querySelectorAll('[data-audit-log-filter-form]').forEach((form) => {
    const scope = form.querySelector('[data-audit-scope]');
    if (scope) scope.addEventListener('change', () => updateOrganizationFilter(form));
    updateOrganizationFilter(form);
  });

  document.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-audit-details-toggle]');
    if (!trigger) return;
    const detailsRow = document.getElementById(trigger.getAttribute('aria-controls'));
    if (!detailsRow) return;
    const expanded = trigger.getAttribute('aria-expanded') === 'true';
    trigger.setAttribute('aria-expanded', String(!expanded));
    trigger.classList.toggle('is-expanded', !expanded);
    detailsRow.hidden = expanded;
  });

  document.querySelectorAll('[data-audit-page-size-form] select[name="pageSize"]').forEach((select) => {
    select.addEventListener('change', () => select.form.requestSubmit());
  });
})();
