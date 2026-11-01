document.addEventListener('DOMContentLoaded', () => {
  const dialog = document.querySelector('[data-task-create-dialog]');
  const openButton = document.querySelector('[data-open-task-modal]');
  if (!dialog || !openButton) return;

  const closeButtons = dialog.querySelectorAll('[data-close-task-modal]');
  const prioritySelect = dialog.querySelector('[data-task-priority-select]');
  const priorityIndicator = dialog.querySelector('[data-task-priority-indicator]');
  const priorityLabels = { low: 'Low', normal: 'Medium', high: 'High', urgent: 'Urgent' };

  function updatePriorityIndicator() {
    if (!prioritySelect || !priorityIndicator) return;
    const priority = prioritySelect.value;
    const label = priorityLabels[priority] || priority;
    const priorityClass = priority === 'urgent' ? 'critical' : priority;
    priorityIndicator.className = `organization-task-priority organization-task-priority--${priorityClass}`;
    priorityIndicator.setAttribute('aria-label', `${label} priority`);
    const icon = priorityIndicator.querySelector('.organization-task-priority__icon');
    priorityIndicator.replaceChildren(icon, document.createTextNode(label));
  }

  openButton.addEventListener('click', () => dialog.showModal());
  closeButtons.forEach((button) => button.addEventListener('click', () => dialog.close()));
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
  if (prioritySelect) prioritySelect.addEventListener('change', updatePriorityIndicator);
  updatePriorityIndicator();

  if (dialog.dataset.taskCreateErrors === 'true') {
    dialog.showModal();
    const invalidField = dialog.querySelector('[aria-invalid="true"]') || dialog.querySelector('.form-error');
    if (invalidField?.previousElementSibling?.focus) invalidField.previousElementSibling.focus();
  }
});
