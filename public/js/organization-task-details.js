(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', function () {
    const dialog = document.querySelector('[data-task-detail-dialog]');
    const content = dialog && dialog.querySelector('[data-task-detail-content]');
    if (!dialog || !content) return;

    function openDetails(button) {
      const calendarTaskId = button.dataset.calendarTaskDetails;
      const card = calendarTaskId
        ? document.querySelector(`[data-calendar-task-card="${calendarTaskId}"]`)
        : button.closest('.organization-task-card');
      if (!card) return;

      const copy = card.cloneNode(true);
      copy.hidden = false;
      copy.querySelectorAll('[data-open-task-details]').forEach((element) => element.remove());
      const suffix = `-detail-${Date.now()}`;
      const idMap = new Map();
      copy.querySelectorAll('[id]').forEach((element) => {
        const oldId = element.id;
        const newId = `${oldId}${suffix}`;
        idMap.set(oldId, newId);
        element.id = newId;
      });
      copy.querySelectorAll('[for], [aria-describedby], [aria-labelledby]').forEach((element) => {
        ['for', 'aria-describedby', 'aria-labelledby'].forEach((attribute) => {
          const value = element.getAttribute(attribute);
          if (!value) return;
          element.setAttribute(attribute, value.split(/\s+/).map((id) => idMap.get(id) || id).join(' '));
        });
      });

      content.replaceChildren(copy);
      dialog.showModal();
    }

    document.addEventListener('click', function (event) {
      const button = event.target.closest('[data-open-task-details]');
      if (button) openDetails(button);
      if (event.target.closest('[data-close-task-details]')) dialog.close();
      if (event.target === dialog) dialog.close();
    });
    document.addEventListener('submit', function (event) {
      const form = event.target.closest('.workspace-task-form');
      const fileInput = form && form.querySelector('[data-requires-file="true"]');
      if (!fileInput || !event.submitter || event.submitter.value !== 'submit') return;
      if (!fileInput.files.length) {
        fileInput.setCustomValidity('Attach a supporting file before resubmitting this task.');
        fileInput.reportValidity();
        event.preventDefault();
      } else {
        fileInput.setCustomValidity('');
      }
    });
    document.addEventListener('change', function (event) {
      if (event.target.matches('[data-requires-file="true"]')) event.target.setCustomValidity('');
    });
    dialog.addEventListener('close', function () {
      content.replaceChildren();
    });
  });
})();
