document.addEventListener('DOMContentLoaded', () => {
  const search = document.querySelector('[data-document-search-input]');
  const categoryFilters = Array.from(document.querySelectorAll('[data-document-category-filter]'));
  const results = document.querySelector('[data-document-search-results]');
  const emptyState = document.querySelector('[data-document-search-empty]');
  const documents = Array.from(document.querySelectorAll('[data-searchable-document]'));
  if (!search || !categoryFilters.length || !results || !emptyState) return;

  function updateResults() {
    const query = search.value.trim().toLocaleLowerCase();
    const selectedCategory = categoryFilters.find((filter) => filter.getAttribute('aria-pressed') === 'true')?.dataset.documentCategoryFilter || 'all';
    let visibleCount = 0;

    documents.forEach((document) => {
      const searchableText = (document.dataset.documentSearchText || '').toLocaleLowerCase();
      const matchesQuery = !query || searchableText.includes(query);
      const matchesCategory = selectedCategory === 'all'
        || document.dataset.documentCategory === selectedCategory;
      const matches = matchesQuery && matchesCategory;
      document.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    emptyState.hidden = visibleCount > 0;
    if (query || selectedCategory !== 'all') {
      emptyState.textContent = query && selectedCategory !== 'all'
        ? 'No documents match the selected category and search.'
        : query
          ? 'No documents match your search.'
          : 'No documents are available in this category.';
      results.textContent = `${visibleCount} matching ${visibleCount === 1 ? 'document' : 'documents'}`;
    } else {
      emptyState.textContent = 'No documents are available to your organization role.';
      results.textContent = `${visibleCount} ${visibleCount === 1 ? 'document' : 'documents'}`;
    }
  }

  search.addEventListener('input', updateResults);
  categoryFilters.forEach((filter) => {
    filter.addEventListener('click', () => {
      categoryFilters.forEach((item) => {
        const selected = item === filter;
        item.setAttribute('aria-pressed', String(selected));
        item.classList.toggle('is-selected', selected);
      });
      updateResults();
    });
  });
});
