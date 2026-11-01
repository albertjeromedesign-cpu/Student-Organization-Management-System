document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-approved-document-select]').forEach((selector) => {
    const form = selector.closest('form');
    const openLink = form?.querySelector('[data-approved-document-open]');
    if (!openLink) return;

    function updateSelectedDocumentLink() {
      const option = selector.selectedOptions[0];
      if (option?.value && option.dataset.openUrl) {
        openLink.href = option.dataset.openUrl;
        openLink.hidden = false;
      } else {
        openLink.removeAttribute('href');
        openLink.hidden = true;
      }
    }

    selector.addEventListener('change', updateSelectedDocumentLink);
    updateSelectedDocumentLink();
  });
});
