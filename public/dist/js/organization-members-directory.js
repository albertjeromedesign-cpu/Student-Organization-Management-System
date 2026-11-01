(function initializeOrganizationMemberSearch() {
  const search = document.querySelector('[data-member-directory-search]');
  const cards = Array.from(document.querySelectorAll('[data-directory-card]'));
  const sections = Array.from(document.querySelectorAll('[data-directory-section]'));
  const noResults = document.querySelector('[data-directory-no-results]');
  if (!search || !cards.length) return;

  search.addEventListener('input', () => {
    const query = search.value.trim().toLocaleLowerCase();
    let visibleCount = 0;

    cards.forEach((card) => {
      const matches = !query || card.dataset.searchText.includes(query);
      card.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    sections.forEach((section) => {
      const sectionCards = Array.from(section.querySelectorAll('[data-directory-card]'));
      const sectionVisibleCount = sectionCards.filter((card) => !card.hidden).length;
      const emptyMessage = section.querySelector('[data-directory-empty]');
      if (emptyMessage) emptyMessage.hidden = !query || sectionVisibleCount > 0;
    });

    if (noResults) noResults.hidden = !query || visibleCount > 0;
  });
})();
