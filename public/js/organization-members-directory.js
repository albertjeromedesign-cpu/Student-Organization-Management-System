(function initializeOrganizationMemberSearch() {
  const search = document.querySelector('[data-member-directory-search]');
  const cards = Array.from(document.querySelectorAll('[data-directory-card]'));
  const sections = Array.from(document.querySelectorAll('[data-directory-section]'));
  const noResults = document.querySelector('[data-directory-no-results]');
  if (!search || !cards.length) return;

  function updateResults() {
    const query = search.value.trim().toLocaleLowerCase();
    let visibleCount = 0;

    cards.forEach((card) => {
      const matchesQuery = !query || card.dataset.searchText.includes(query);
      const matches = matchesQuery;
      card.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    sections.forEach((section) => {
      const sectionCards = Array.from(section.querySelectorAll('[data-directory-card]'));
      const sectionVisibleCount = sectionCards.filter((card) => !card.hidden).length;
      const emptyMessage = section.querySelector('[data-directory-empty]');
      const count = section.querySelector('[data-directory-count]');
      if (count) {
        count.textContent = `${sectionVisibleCount} ${sectionVisibleCount === 1 ? 'officer' : 'officers'}`;
      }
      if (emptyMessage) emptyMessage.hidden = !query || sectionVisibleCount > 0;
      section.hidden = sectionCards.length > 0 && sectionVisibleCount === 0;
    });

    if (noResults) noResults.hidden = !query || visibleCount > 0;
  }

  let debounceTimer;
  search.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateResults, 300);
  });
  updateResults();
})();
