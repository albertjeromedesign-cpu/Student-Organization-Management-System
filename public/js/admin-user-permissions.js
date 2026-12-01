(() => {
  const form = document.querySelector('[data-permission-assignment-form]');
  if (!form) return;

  const errorMessage = form.querySelector('[data-permission-dependency-error]');
  const errorText = errorMessage.querySelector('[data-alert-message]');
  const checkboxes = Array.from(form.querySelectorAll('input[name="permissions"]'));

  function getMissingDependencies() {
    const enabled = new Set(
      checkboxes.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.value),
    );
    const missing = [];
    for (const checkbox of checkboxes) {
      if (!checkbox.checked) continue;
      const dependencies = checkbox.dataset.requiresPermissions
        .split(',')
        .map((dependency) => dependency.trim())
        .filter(Boolean);
      for (const dependency of dependencies) {
        if (!enabled.has(dependency)) missing.push(`${checkbox.value} requires ${dependency}.`);
      }
    }
    return missing;
  }

  function updateDependencyMessage() {
    const missing = getMissingDependencies();
    errorText.textContent = missing.join(' ');
    errorMessage.hidden = missing.length === 0;
    return missing.length === 0;
  }

  form.addEventListener('change', updateDependencyMessage);
  form.addEventListener('submit', (event) => {
    if (!updateDependencyMessage()) {
      event.preventDefault();
      errorMessage.focus();
    }
  });
})();
