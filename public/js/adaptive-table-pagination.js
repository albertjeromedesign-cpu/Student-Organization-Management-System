(function initializeAdaptiveTablePagination(global) {
  const FALLBACK_ROW_HEIGHT = 52;
  const RESERVED_HEIGHT = 76;
  const MAX_PAGE_SIZE = 200;
  const PAGE_SIZE_OPTIONS = [5, 10, 25, 50, 100];

  function calculatePageSize({
    viewportHeight,
    containerTop,
    headerHeight,
    rowHeights,
    minPageSize = 1,
    reservedHeight = RESERVED_HEIGHT,
  }) {
    const availableHeight = Math.max(
      0,
      Number(viewportHeight) - Math.max(0, Number(containerTop) || 0)
        - (Number(headerHeight) || 0) - reservedHeight,
    );
    const heights = rowHeights.map((height) => (
      Number.isFinite(Number(height)) && Number(height) > 0
        ? Number(height)
        : FALLBACK_ROW_HEIGHT
    ));
    const averageHeight = heights.length
      ? heights.reduce((total, height) => total + height, 0) / heights.length
      : FALLBACK_ROW_HEIGHT;
    let rows = 0;
    let usedHeight = 0;

    for (const height of heights) {
      if (rows > 0 && usedHeight + height > availableHeight) break;
      usedHeight += height;
      rows += 1;
    }

    if (rows === heights.length && usedHeight < availableHeight) {
      rows += Math.floor((availableHeight - usedHeight) / averageHeight);
    }

    const requestedMinimum = Number(minPageSize);
    const safeMinimum = Number.isSafeInteger(requestedMinimum) && requestedMinimum > 0
      ? Math.min(MAX_PAGE_SIZE, requestedMinimum)
      : 1;
    return Math.min(MAX_PAGE_SIZE, Math.max(safeMinimum, rows));
  }

  function getPaginationItems(currentPage, totalPages) {
    const pageCount = Math.max(1, Number(totalPages) || 1);
    const page = Math.max(1, Math.min(pageCount, Number(currentPage) || 1));
    if (pageCount <= 7) {
      return Array.from({ length: pageCount }, (_, index) => index + 1);
    }
    if (page <= 4) return [1, 2, 3, 4, 5, '…', pageCount];
    if (page >= pageCount - 3) {
      return [1, '…', ...Array.from({ length: 5 }, (_, index) => pageCount - 4 + index)];
    }
    return [1, '…', page - 1, page, page + 1, '…', pageCount];
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { calculatePageSize, getPaginationItems };
  }
  if (!global.document) return;

  const initializedTables = new WeakSet();
  const rowHeights = new WeakMap();
  const rowDisplays = new WeakMap();
  const tableStates = new Map();
  const serverPaginationStates = new WeakMap();
  const resizeObserver = typeof global.ResizeObserver === 'function'
    ? new global.ResizeObserver((entries) => {
      entries.forEach(({ target }) => {
        tableStates.forEach((state) => {
          if (state.container === target && state.table.isConnected) state.update();
        });
      });
    })
    : null;

  function watchTable(table, container, update, mutationObserver = null) {
    tableStates.set(table, { table, container, update, mutationObserver });
    resizeObserver?.observe(container);
  }

  function removeDetachedTables() {
    tableStates.forEach((state, table) => {
      if (table.isConnected) return;
      resizeObserver?.unobserve(state.container);
      state.mutationObserver?.disconnect();
      tableStates.delete(table);
    });
  }

  global.addEventListener('resize', () => {
    tableStates.forEach((state, table) => {
      if (table.isConnected) state.update();
      else {
        resizeObserver?.unobserve(state.container);
        state.mutationObserver?.disconnect();
        tableStates.delete(table);
      }
    });
  });

  function tableRows(table) {
    return Array.from(table.tBodies).flatMap((body) => Array.from(body.rows))
      .filter((row) => !row.classList.contains('empty-cell')
        && !row.hasAttribute('data-adaptive-pagination-empty'));
  }

  function visibleRows(rows) {
    return rows.filter((row) => !row.hidden && rowDisplays.get(row) !== 'none');
  }

  function measureRows(rows) {
    rows.forEach((row) => {
      if (!row.hidden && row.style.display !== 'none') {
        const height = row.getBoundingClientRect().height;
        if (height > 0) rowHeights.set(row, height);
      }
      if (!rowDisplays.has(row)) rowDisplays.set(row, row.style.display);
    });
    return rows.map((row) => rowHeights.get(row) || FALLBACK_ROW_HEIGHT);
  }

  function getPageSize(table, container, rows) {
    const tableRect = container.getBoundingClientRect();
    const headerHeight = table.tHead?.getBoundingClientRect().height || 0;
    return calculatePageSize({
      viewportHeight: global.innerHeight,
      containerTop: tableRect.top,
      headerHeight,
      rowHeights: measureRows(rows),
      minPageSize: table.dataset?.adaptiveMinPageSize,
    });
  }

  function getServerLayoutSignature(table, container) {
    const containerRect = container.getBoundingClientRect();
    const headerHeight = table.tHead?.getBoundingClientRect().height || 0;
    return [
      Number(global.innerWidth) || 0,
      Number(global.innerHeight) || 0,
      Math.round(Number(containerRect.top) || 0),
      Math.round(Number(containerRect.width) || 0),
      Math.round(Number(headerHeight) || 0),
    ].join(':');
  }

  function createPager(table) {
    const pager = global.document.createElement('nav');
    pager.className = 'adaptive-table-pagination';
    pager.setAttribute('aria-label', `${table.getAttribute('aria-label') || 'Table'} pagination`);

    const status = global.document.createElement('span');
    status.className = 'adaptive-table-pagination__status';
    status.setAttribute('aria-live', 'polite');
    status.setAttribute('aria-atomic', 'true');

    const pageSizeLabel = global.document.createElement('label');
    pageSizeLabel.className = 'adaptive-table-pagination__page-size';
    pageSizeLabel.textContent = 'Rows per page';
    const pageSizeSelect = global.document.createElement('select');
    pageSizeSelect.setAttribute('aria-label', 'Rows per page');
    pageSizeLabel.append(pageSizeSelect);

    const previous = global.document.createElement('button');
    previous.type = 'button';
    previous.className = 'table-pagination__arrow';
    previous.setAttribute('aria-label', 'Previous page');
    const previousIcon = global.document.createElement('i');
    previousIcon.className = 'nav-icon';
    previousIcon.setAttribute('data-lucide', 'chevron-left');
    previousIcon.setAttribute('aria-hidden', 'true');
    previousIcon.setAttribute('focusable', 'false');
    previous.append(previousIcon);

    const pageNumbers = global.document.createElement('span');
    pageNumbers.className = 'table-pagination__pages';
    const next = global.document.createElement('button');
    next.type = 'button';
    next.className = 'table-pagination__arrow';
    next.setAttribute('aria-label', 'Next page');
    const nextIcon = global.document.createElement('i');
    nextIcon.className = 'nav-icon';
    nextIcon.setAttribute('data-lucide', 'chevron-right');
    nextIcon.setAttribute('aria-hidden', 'true');
    nextIcon.setAttribute('focusable', 'false');
    next.append(nextIcon);

    const controls = global.document.createElement('div');
    controls.className = 'table-pagination__controls';
    controls.append(previous, pageNumbers, next);
    pager.append(status, pageSizeLabel, controls);
    return { pager, previous, status, next, pageNumbers, pageSizeSelect };
  }

  function initializeClientTable(table) {
    const container = table.closest('.table-scroll, .workspace-table-wrap, .governance-table-wrap, .registration-table-wrap')
      || table.parentElement;
    if (!container) return;

    const {
      pager,
      previous,
      status,
      next,
      pageNumbers,
      pageSizeSelect,
    } = createPager(table);
    const paginationCard = table.closest('[data-adaptive-pagination-card]');
    const paginationFooter = paginationCard?.querySelector('[data-adaptive-pagination-footer]');
    if (paginationFooter) paginationFooter.append(pager);
    else container.insertAdjacentElement('afterend', pager);
    let currentPage = 1;
    let currentPageSize = null;
    let selectedPageSize = null;

    function render(resetPage = false) {
      const rows = tableRows(table);
      if (resetPage) currentPage = 1;
      const automaticPageSize = getPageSize(table, container, rows);
      const pageSize = selectedPageSize || automaticPageSize;
      if (currentPageSize !== null && currentPageSize !== pageSize) currentPage = 1;
      currentPageSize = pageSize;
      const minimumPageSize = Number(table.dataset?.adaptiveMinPageSize) || 1;
      const pageSizeOptions = Array.from(new Set([
        pageSize,
        ...PAGE_SIZE_OPTIONS.filter((size) => size >= minimumPageSize),
      ])).sort((left, right) => left - right);
      pageSizeSelect.replaceChildren();
      pageSizeOptions.forEach((size) => {
        const option = global.document.createElement('option');
        option.value = String(size);
        option.textContent = String(size);
        pageSizeSelect.append(option);
      });
      pageSizeSelect.value = String(pageSize);
      const matches = visibleRows(rows);
      const totalPages = Math.max(1, Math.ceil(matches.length / pageSize));
      currentPage = Math.min(currentPage, totalPages);
      const firstIndex = (currentPage - 1) * pageSize;
      const lastIndex = Math.min(firstIndex + pageSize, matches.length);
      const visibleOnPage = new Set(matches.slice(firstIndex, lastIndex));
      const itemLabel = String(table.dataset?.adaptivePaginationLabel || '').trim();
      const itemSuffix = itemLabel ? ` ${itemLabel}` : '';

      rows.forEach((row) => {
        row.style.display = row.hidden || visibleOnPage.has(row)
          ? (rowDisplays.get(row) || '')
          : 'none';
      });

      status.textContent = matches.length
        ? `Showing ${firstIndex + 1}-${lastIndex} of ${matches.length}${itemSuffix}`
        : `Showing 0-0 of 0${itemSuffix}`;
      pager.hidden = false;
      previous.disabled = currentPage <= 1;
      next.disabled = currentPage >= totalPages;
      pageNumbers.replaceChildren();
      getPaginationItems(currentPage, totalPages).forEach((item) => {
        if (item === '…') {
          const ellipsis = global.document.createElement('span');
          ellipsis.className = 'table-pagination__ellipsis';
          ellipsis.setAttribute('aria-hidden', 'true');
          ellipsis.textContent = item;
          pageNumbers.append(ellipsis);
          return;
        }

        const pageButton = global.document.createElement('button');
        pageButton.type = 'button';
        pageButton.className = 'table-pagination__page';
        pageButton.textContent = String(item);
        pageButton.setAttribute('aria-label', `Page ${item}`);
        if (item === currentPage) pageButton.setAttribute('aria-current', 'page');
        pageButton.addEventListener('click', () => {
          currentPage = item;
          render();
        });
        pageNumbers.append(pageButton);
      });
    }

    previous.addEventListener('click', () => {
      currentPage = Math.max(1, currentPage - 1);
      render();
    });
    next.addEventListener('click', () => {
      currentPage += 1;
      render();
    });
    pageSizeSelect.addEventListener('change', () => {
      const requestedSize = Number(pageSizeSelect.value);
      if (!Number.isSafeInteger(requestedSize) || requestedSize < 1) return;
      selectedPageSize = requestedSize;
      render(true);
    });

    const observer = new MutationObserver(() => render(true));
    Array.from(table.tBodies).forEach((body) => observer.observe(body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['hidden'],
    }));
    watchTable(table, container, render, observer);
    render();
  }

  function initializeServerTable(table, wrapper) {
    const resultsRegion = table.closest('[data-live-search-results]');
    const form = Array.from(global.document.querySelectorAll('[data-live-search-form]'))
      .find((candidate) => resultsRegion && candidate.dataset.liveSearchTarget === `#${resultsRegion.id}`);
    if (!form) {
      console.error('[adaptive-pagination] Server-paginated table has no matching live-search form.');
      return;
    }

    let sizeInput = form.querySelector('[data-adaptive-page-size-input]');
    if (!sizeInput) {
      sizeInput = global.document.createElement('input');
      sizeInput.type = 'hidden';
      sizeInput.name = 'pageSize';
      sizeInput.dataset.adaptivePageSizeInput = '';
      form.append(sizeInput);
    }
    sizeInput.value = String(wrapper.dataset.pageSize || sizeInput.value || '');
    const stateOwner = resultsRegion || form;
    let regionStates = serverPaginationStates.get(stateOwner);
    if (!regionStates) {
      regionStates = new Map();
      serverPaginationStates.set(stateOwner, regionStates);
    }
    const tableKey = table.dataset?.adaptivePaginationKey
      || table.id
      || table.className
      || 'table';
    let tableState = regionStates.get(tableKey);
    if (!tableState) {
      tableState = { layoutSignature: null };
      regionStates.set(tableKey, tableState);
    }

    function updateSize() {
      const layoutSignature = getServerLayoutSignature(table, wrapper);
      if (tableState.layoutSignature === layoutSignature) return;
      tableState.layoutSignature = layoutSignature;

      const rows = tableRows(table);
      const nextSize = String(getPageSize(table, wrapper, rows));
      if (sizeInput.value === nextSize) return;

      const previousSize = Math.max(
        1,
        Number.parseInt(sizeInput.value, 10)
          || Number.parseInt(wrapper.dataset.pageSize, 10)
          || Number(nextSize),
      );
      const pageUrl = new URL(global.location.href);
      const currentPage = Math.max(1, Number.parseInt(pageUrl.searchParams.get('page'), 10) || 1);
      const currentOffset = (currentPage - 1) * previousSize;
      const nextPage = Math.floor(currentOffset / Number(nextSize)) + 1;
      pageUrl.searchParams.set('page', String(nextPage));
      pageUrl.searchParams.set('pageSize', nextSize);

      sizeInput.value = nextSize;
      wrapper.dataset.pageSize = nextSize;
      form.dataset.adaptivePaginationUrl = pageUrl.toString();
      try {
        if (typeof form.requestSubmit === 'function') form.requestSubmit();
        else form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      } finally {
        delete form.dataset.adaptivePaginationUrl;
      }
    }

    watchTable(table, wrapper, updateSize);
    updateSize();
  }

  function initializeTables(root = global.document) {
    const tables = [];
    if (root.matches?.('table:not([data-adaptive-pagination="off"])')) tables.push(root);
    tables.push(...root.querySelectorAll('table:not([data-adaptive-pagination="off"])'));
    tables.forEach((table) => {
      if (initializedTables.has(table)) return;
      const reorderTable = table.querySelector('tbody[data-position-list], tbody[data-academic-year-list]');
      if (reorderTable && table.dataset?.adaptivePagination !== 'on') return;
      initializedTables.add(table);
      const serverWrapper = table.closest('[data-adaptive-pagination="server"]');
      const resultsRegion = table.closest('[data-live-search-results]');
      const hasExistingServerPagination = resultsRegion?.querySelector('a[data-live-search-page]');
      if (serverWrapper || hasExistingServerPagination) {
        const container = serverWrapper
          || table.closest('.table-scroll, .workspace-table-wrap, .governance-table-wrap, .registration-table-wrap')
          || table.parentElement;
        if (container) initializeServerTable(table, container);
      }
      else initializeClientTable(table);
    });
  }

  global.document.addEventListener('DOMContentLoaded', () => {
    initializeTables();
    const observer = new MutationObserver((records) => {
      records.forEach((record) => record.addedNodes.forEach((node) => {
        if (node.nodeType === 1) initializeTables(node);
      }));
      removeDetachedTables();
    });
    observer.observe(global.document.body, { childList: true, subtree: true });
  });
})(typeof window === 'undefined' ? globalThis : window);
