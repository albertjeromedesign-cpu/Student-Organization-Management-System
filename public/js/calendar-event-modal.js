document.addEventListener('DOMContentLoaded', () => {
  function wireDialog(dialog, openButtons, closeSelector) {
    if (!dialog) return;
    openButtons.forEach((button) => button.addEventListener('click', () => dialog.showModal()));
    dialog.querySelectorAll(closeSelector).forEach((button) => {
      button.addEventListener('click', () => dialog.close());
    });
    dialog.addEventListener('click', (event) => {
      if (event.target === dialog) dialog.close();
    });
  }

  const editDialog = document.querySelector('[data-event-edit-dialog]');
  const editForm = editDialog?.querySelector('[data-event-edit-form]');
  const editOpenButtons = [...document.querySelectorAll('[data-open-event-edit-modal]')];
  if (!editDialog || !editForm) return;

  function updateActionButtons(eventStatus) {
    const saveDraftButton = editForm.querySelector('[data-save-event-draft]');
    const publishLabel = editForm.querySelector('[data-publish-event-label]');
    if (saveDraftButton) saveDraftButton.hidden = eventStatus !== 'draft';
    if (publishLabel) publishLabel.textContent = 'Publish event';
  }

  editOpenButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const values = JSON.parse(button.dataset.eventValues || '{}');
      editForm.reset();
      editForm.action = button.dataset.updateUrl;
      const eventStatus = button.dataset.eventStatus || 'draft';
      updateActionButtons(eventStatus);
      for (const [name, value] of Object.entries(values)) {
        if (name === 'collaboratorOrganizationIds') continue;
        const field = editForm.elements.namedItem(name);
        if (field && 'value' in field) field.value = value ?? '';
      }
      const selectedCollaboratorIds = new Set(
        (Array.isArray(values.collaboratorOrganizationIds) ? values.collaboratorOrganizationIds : [])
          .map(String)
      );
      editForm.querySelectorAll('input[name="collaboratorOrganizationIds"]').forEach((checkbox) => {
        checkbox.checked = selectedCollaboratorIds.has(checkbox.value);
        checkbox.dispatchEvent(new Event('change', { bubbles: true }));
      });
      const posterInput = editForm.querySelector('[id$="-poster-input"]');
      const posterPreview = editForm.querySelector('[id$="-poster-preview"]');
      if (posterInput) posterInput.value = '';
      if (posterPreview) {
        posterPreview.src = button.dataset.posterPath || '/images/event-poster-placeholder.svg';
        posterPreview.dataset.currentSrc = posterPreview.src;
        posterPreview.alt = button.dataset.posterPath
          ? `Current poster for ${values.title || 'Untitled draft'}`
          : 'Event poster placeholder';
      }
      const documentSelector = editForm.querySelector('[data-approved-document-select]');
      const selectedDocument = values.approvedEventDocumentId;
      if (documentSelector && selectedDocument && ![...documentSelector.options].some((option) => option.value === String(selectedDocument))) {
        const option = new Option(button.dataset.documentName || 'Current organization document', String(selectedDocument), true, true);
        documentSelector.add(option);
      }
      documentSelector?.dispatchEvent(new Event('change'));
      const currentDocument = editForm.querySelector('[data-event-document-current]');
      const currentDocumentName = editForm.querySelector('[data-event-document-name]');
      const currentDocumentLink = editForm.querySelector('[data-event-document-link]');
      if (currentDocument && currentDocumentName && currentDocumentLink && button.dataset.documentName) {
        currentDocumentName.textContent = button.dataset.documentName;
        currentDocumentLink.href = button.dataset.documentUrl || '';
        currentDocument.hidden = false;
      } else if (currentDocument) {
        currentDocument.hidden = true;
      }
      editDialog.querySelector('[data-event-edit-title]').textContent = `Edit ${values.title || 'Untitled draft'}`;
      editDialog.showModal();
    });
  });
  if (editDialog.dataset.openOnLoad === 'true') {
    updateActionButtons(editDialog.dataset.eventStatus || 'draft');
    const currentDocumentName = editDialog.dataset.documentName;
    const currentDocument = editForm.querySelector('[data-event-document-current]');
    const currentDocumentLabel = editForm.querySelector('[data-event-document-name]');
    const currentDocumentLink = editForm.querySelector('[data-event-document-link]');
    if (currentDocument && currentDocumentName && currentDocumentLabel && currentDocumentLink) {
      currentDocumentLabel.textContent = currentDocumentName;
      currentDocumentLink.href = editDialog.dataset.documentUrl || '';
      currentDocument.hidden = false;
    }
    editDialog.showModal();
  }
  wireDialog(editDialog, [], '[data-close-event-edit-modal]');
});
