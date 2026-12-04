(function () {
  document.querySelectorAll('[data-audit-log-filter-form]').forEach((form) => {
    const scope = form.querySelector('[data-audit-scope]');
    const organizationFilter = form.querySelector('[data-audit-organization-filter]');
    const organizationSelect = form.querySelector('[data-audit-organization-select]');
    if (!scope || !organizationFilter || !organizationSelect) return;

    function updateOrganizationFilter() {
      const showOrganization = scope.value === 'organization';
      organizationFilter.hidden = !showOrganization;
      organizationSelect.disabled = !showOrganization;
      organizationSelect.required = showOrganization;
    }

    scope.addEventListener('change', updateOrganizationFilter);
    updateOrganizationFilter();
  });

  document.querySelectorAll('[data-audit-page-size-form] select[name="pageSize"]').forEach((select) => {
    select.addEventListener('change', () => select.form.requestSubmit());
  });
})();
