document.addEventListener('DOMContentLoaded', () => {
  const list = document.querySelector('[data-organization-list]');
  const table = list?.querySelector('[data-organization-table]');
  const body = table?.tBodies[0];
  const searchInput = list?.querySelector('[data-organization-search]');
  const statusFilter = list?.querySelector('[data-organization-status-filter]');
  const emptyRow = body?.querySelector('[data-organization-empty]');

  if (!list || !body || !searchInput || !statusFilter || !emptyRow) {
    console.error('[admin-organizations] The organization list controls are incomplete.');
    return;
  }

  const rows = Array.from(body.querySelectorAll('[data-organization-row]'));
  const emptyCell = emptyRow.querySelector('td');

  function applyFilters() {
    const query = searchInput.value.trim().toLocaleLowerCase();
    const selectedStatus = statusFilter.value;
    let visibleCount = 0;

    rows.forEach((row) => {
      const name = row.querySelector('[data-organization-name-cell]').textContent
        .trim()
        .toLocaleLowerCase();
      const status = row.querySelector('[data-organization-status]').textContent
        .trim()
        .toLocaleLowerCase();
      const matches = name.includes(query) && (!selectedStatus || status === selectedStatus);

      row.hidden = !matches;
      if (matches) visibleCount += 1;
    });

    emptyRow.hidden = visibleCount > 0;
    const emptyMessage = rows.length
      ? 'No organizations match your filters.'
      : 'No organizations exist yet.';
    if (emptyCell.textContent !== emptyMessage) emptyCell.textContent = emptyMessage;
  }

  searchInput.addEventListener('input', applyFilters);
  statusFilter.addEventListener('change', applyFilters);

  document.addEventListener('click', (event) => {
    list.querySelectorAll('.organization-actions[open]').forEach((menu) => {
      if (!menu.contains(event.target)) menu.open = false;
    });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape') return;
    list.querySelectorAll('.organization-actions[open]').forEach((menu) => {
      menu.open = false;
    });
  });

  const contentObserver = new MutationObserver(applyFilters);
  contentObserver.observe(body, { childList: true, characterData: true, subtree: true });

  applyFilters();
});
