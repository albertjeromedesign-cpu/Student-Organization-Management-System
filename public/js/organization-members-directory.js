(function initializeOrganizationMemberSearch() {
  const search = document.querySelector('[data-member-directory-search]');
  const cards = Array.from(document.querySelectorAll('[data-directory-card]'));
  const sections = Array.from(document.querySelectorAll('[data-directory-section]'));
  const noResults = document.querySelector('[data-directory-no-results]');
  const memberTypeFilter = document.querySelector('[data-local-search-filter="role"]');
  if (!search || !cards.length) return;

  function updateResults() {
    const query = search.value.trim().toLocaleLowerCase();
    const memberType = memberTypeFilter?.value || 'all';
    let visibleCount = 0;

    cards.forEach((card) => {
      const matchesQuery = !query || card.dataset.searchText.includes(query);
      const matchesType = memberType === 'all' || card.dataset.directoryRole === memberType;
      const matches = matchesQuery && matchesType;
      card.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    sections.forEach((section) => {
      const sectionCards = Array.from(section.querySelectorAll('[data-directory-card]'));
      const sectionVisibleCount = sectionCards.filter((card) => !card.hidden).length;
      const emptyMessage = section.querySelector('[data-directory-empty]');
      const count = section.querySelector('[data-directory-count]');
      if (count) {
        const label = section.dataset.directoryRole === 'officer' ? 'officer' : 'member';
        count.textContent = `${sectionVisibleCount} ${sectionVisibleCount === 1 ? label : `${label}s`}`;
      }
      if (emptyMessage) emptyMessage.hidden = !query || sectionVisibleCount > 0;
      section.hidden = (memberType !== 'all' && section.dataset.directoryRole !== memberType)
        || (sectionCards.length > 0 && sectionVisibleCount === 0);
    });

    if (noResults) noResults.hidden = (!query && memberType === 'all') || visibleCount > 0;
  }

  let debounceTimer;
  search.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateResults, 300);
  });
  memberTypeFilter?.addEventListener('change', updateResults);
  updateResults();
})();
