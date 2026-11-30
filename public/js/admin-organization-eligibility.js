document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-organization-eligibility-form]').forEach((form) => {
    const eligibility = form.querySelector('[data-join-eligibility]');
    const departmentField = form.querySelector('[data-join-department-field]');
    const departmentSelect = form.querySelector('[data-join-department]');

    if (!eligibility || !departmentField || !departmentSelect) return;

    const syncDepartmentField = () => {
      const departmentOnly = eligibility.value === 'department_only';
      departmentField.hidden = !departmentOnly;
      departmentSelect.disabled = !departmentOnly;
      departmentSelect.required = departmentOnly;
      if (!departmentOnly) departmentSelect.value = '';
    };

    eligibility.addEventListener('change', syncDepartmentField);
    syncDepartmentField();
  });
});
