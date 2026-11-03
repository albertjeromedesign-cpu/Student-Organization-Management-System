document.addEventListener('DOMContentLoaded', () => {
  const search = document.querySelector('[data-meeting-minutes-search]');
  const yearFilter = document.querySelector('[data-local-search-filter="year"]');
  const uploaderFilter = document.querySelector('[data-local-search-filter="uploader"]');
  const results = document.querySelector('[data-meeting-minutes-search-results]');
  const emptyState = document.querySelector('[data-meeting-minutes-empty]');
  const minutes = Array.from(document.querySelectorAll('[data-searchable-meeting-minute]'));
  if (!search || !results || !emptyState) return;

  function updateResults() {
    const query = search.value.trim().toLocaleLowerCase();
    const selectedYear = yearFilter?.value || 'all';
    const selectedUploader = uploaderFilter?.value || 'all';
    const hasFilters = selectedYear !== 'all' || selectedUploader !== 'all';
    let visibleCount = 0;

    minutes.forEach((minute) => {
      const searchableText = (minute.dataset.meetingSearchText || '').toLocaleLowerCase();
      const matchesQuery = !query || searchableText.includes(query);
      const matchesYear = selectedYear === 'all' || minute.dataset.meetingDateYear === selectedYear;
      const matchesUploader = selectedUploader === 'all' || minute.dataset.meetingUploader === selectedUploader;
      const matches = matchesQuery && matchesYear && matchesUploader;
      minute.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    emptyState.hidden = visibleCount > 0;
    results.textContent = query || hasFilters
      ? `${visibleCount} matching ${visibleCount === 1 ? 'meeting' : 'meetings'}`
      : `${visibleCount} ${visibleCount === 1 ? 'meeting' : 'meetings'}`;
  }

  let debounceTimer;
  const scheduleUpdate = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(updateResults, 300);
  };
  search.addEventListener('input', scheduleUpdate);
  [yearFilter, uploaderFilter].filter(Boolean).forEach((filter) => {
    filter.addEventListener('change', scheduleUpdate);
  });
});
