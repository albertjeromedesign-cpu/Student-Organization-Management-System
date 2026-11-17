document.addEventListener('DOMContentLoaded', () => {
  const search = document.querySelector('[data-document-search-input]');
  const categoryFilter = document.querySelector('[data-document-category-filter]');
  const typeFilter = document.querySelector('[data-local-search-filter="type"]');
  const dateFilter = document.querySelector('[data-local-search-filter="date"]');
  const resetFilters = document.querySelector('[data-document-filter-reset]');
  const results = document.querySelector('[data-document-search-results]');
  const emptyState = document.querySelector('[data-document-search-empty]');
  const filesTitle = document.querySelector('[data-document-files-title]');
  const filesRegion = document.querySelector('[data-document-files-region]');
  const noDocumentsMessage = emptyState?.dataset?.emptyMessage || 'No documents are available to your organization role.';
  const folderCards = Array.from(document.querySelectorAll('.organization-document-folder[data-document-category-filter]'));
  const documents = Array.from(document.querySelectorAll('[data-searchable-document]'));
  if (!search || !categoryFilter || !typeFilter || !dateFilter || !resetFilters || !results || !emptyState) return;

  function getDocumentType(mimeType) {
    if (mimeType === 'application/pdf') return 'pdf';
    if (mimeType.startsWith('image/')) return 'image';
    if (mimeType === 'application/msword'
      || mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'word';
    if (mimeType === 'application/vnd.ms-excel'
      || mimeType === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') return 'spreadsheet';
    return 'other';
  }

  function updateResults() {
    const query = search.value.trim().toLocaleLowerCase();
    const selectedCategory = categoryFilter.value || 'all';
    const selectedType = typeFilter.value || 'all';
    const selectedDateRange = Number(dateFilter.value) || 0;
    const dateThreshold = selectedDateRange
      ? Date.now() - selectedDateRange * 24 * 60 * 60 * 1000
      : 0;
    let visibleCount = 0;

    documents.forEach((file) => {
      const searchableText = (file.dataset.documentSearchText || '').toLocaleLowerCase();
      const mimeType = (file.dataset.documentMimeType || '').toLocaleLowerCase();
      const uploadedAt = Date.parse(file.dataset.documentUploadedAt || '');
      const matchesQuery = !query || searchableText.includes(query);
      const matchesCategory = selectedCategory === 'all'
        || file.dataset.documentCategory === selectedCategory;
      const matchesType = selectedType === 'all' || getDocumentType(mimeType) === selectedType;
      const matchesDate = !dateThreshold || (Number.isFinite(uploadedAt) && uploadedAt >= dateThreshold);
      const matches = matchesQuery && matchesCategory && matchesType && matchesDate;
      file.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    folderCards.forEach((folder) => {
      const selected = folder.dataset.documentCategoryFilter === selectedCategory;
      folder.setAttribute('aria-pressed', String(selected));
      folder.classList.toggle('is-selected', selected);
    });

    const selectedFolder = folderCards.find(
      (folder) => folder.dataset.documentCategoryFilter === selectedCategory,
    );
    const selectedFolderName = selectedFolder
      ?.querySelector('.organization-document-folder__name')
      ?.textContent.trim();
    const listLabel = selectedFolderName || 'All Files';
    if (filesTitle) filesTitle.textContent = listLabel;
    if (filesRegion) filesRegion.setAttribute('aria-label', listLabel);

    const hasFilters = selectedCategory !== 'all' || selectedType !== 'all' || selectedDateRange > 0;
    emptyState.hidden = visibleCount > 0;
    if (visibleCount === 0 && documents.length === 0 && !query && !hasFilters) {
      emptyState.textContent = noDocumentsMessage;
    } else if (query || hasFilters) {
      emptyState.textContent = 'No documents match the selected search and filters.';
    }

    results.textContent = query || hasFilters
      ? `${visibleCount} matching ${visibleCount === 1 ? 'document' : 'documents'}`
      : `${visibleCount} ${visibleCount === 1 ? 'document' : 'documents'}`;
  }

  let debounceTimer;
  search.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateResults, 300);
  });
  [categoryFilter, typeFilter, dateFilter].forEach((filter) => {
    filter.addEventListener('change', updateResults);
  });

  folderCards.forEach((folder) => {
    folder.addEventListener('click', () => {
      categoryFilter.value = folder.dataset.documentCategoryFilter || 'all';
      categoryFilter.dispatchEvent(new Event('change', { bubbles: true }));
    });
  });

  resetFilters.addEventListener('click', () => {
    categoryFilter.value = 'all';
    typeFilter.value = 'all';
    dateFilter.value = 'all';
    search.value = '';
    updateResults();
  });

  updateResults();
});
