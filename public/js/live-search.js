document.addEventListener('DOMContentLoaded', () => {
  const searchForms = Array.from(document.querySelectorAll('[data-live-search-form]'));
  const searches = new Map();

  function updateFilterIndicator(controls) {
    const activeFilters = Array.from(controls.querySelectorAll('[data-live-search-filter]'))
      .filter((filter) => filter.value !== (filter.dataset.resetValue || ''));
    const badge = controls.querySelector('[data-live-search-filter-count]');
    if (badge) {
      badge.textContent = String(activeFilters.length);
      badge.hidden = activeFilters.length === 0;
    }
    controls.querySelector('.system-search-filter__trigger')
      ?.classList.toggle('is-active', activeFilters.length > 0);
  }

  function initializeExclusiveSearchPanels(controls) {
    const filterPanel = controls.querySelector('.system-search-filter');
    const sortControl = controls.querySelector('[data-live-search-sort]');
    if (!filterPanel || !sortControl) return;

    let openPanel = null;
    filterPanel.addEventListener('toggle', () => {
      if (filterPanel.open) {
        openPanel = 'filters';
        sortControl.blur();
      } else if (openPanel === 'filters') {
        openPanel = null;
      }
    });
    sortControl.addEventListener('focus', () => {
      openPanel = 'sort';
      filterPanel.open = false;
    });
    sortControl.addEventListener('blur', () => {
      if (openPanel === 'sort') openPanel = null;
    });
  }

  function syncLinkedForms(form) {
    document.querySelectorAll('[data-live-search-sync-form]').forEach((linkedForm) => {
      const sourceControls = [
        ...form.querySelectorAll('[data-live-search-input]'),
        ...form.querySelectorAll('[data-live-search-filter]'),
        ...form.querySelectorAll('[data-live-search-sort]'),
      ];
      sourceControls.forEach((source) => {
        Array.from(linkedForm.elements)
          .filter((target) => target.name === source.name)
          .forEach((target) => {
            target.value = source.value;
          });
      });
    });
  }

  function syncFormFromUrl(form, url) {
    const params = new URL(url, window.location.href).searchParams;
    form.querySelectorAll('[data-live-search-input], [data-live-search-filter], [data-live-search-sort]').forEach((control) => {
      control.value = params.get(control.name) || control.dataset.resetValue || '';
    });
    form.querySelectorAll('[data-system-search-controls]').forEach(updateFilterIndicator);
  }

  function getFormForTarget(target) {
    return searchForms.find((form) => {
      const selector = form.dataset.liveSearchTarget;
      const result = selector ? document.querySelector(selector) : null;
      return result && result.contains(target);
    });
  }

  async function updateResults(form, { pageUrl = null, pushHistory = false } = {}) {
    const state = searches.get(form);
    if (!state) return;
    clearTimeout(state.timer);
    state.controller?.abort();
    const controller = new AbortController();
    state.controller = controller;
    const target = document.querySelector(form.dataset.liveSearchTarget);
    const status = form.querySelector('[data-live-search-status]');
    if (!target) {
      console.error('[live-search] Result target was not found:', form.dataset.liveSearchTarget);
      if (status) status.textContent = 'Search results could not be updated.';
      return;
    }

    const url = pageUrl
      ? new URL(pageUrl, window.location.href)
      : new URL(form.action || window.location.href, window.location.href);
    if (pageUrl) {
      const adaptivePageSize = form.querySelector('[data-adaptive-page-size-input]')?.value;
      if (adaptivePageSize) url.searchParams.set('pageSize', adaptivePageSize);
    }
    if (!pageUrl) {
      url.search = '';
      new FormData(form).forEach((value, key) => {
        if (key !== 'page' && typeof value === 'string' && value !== '') {
          url.searchParams.append(key, value);
        }
      });
    }

    target.setAttribute('aria-busy', 'true');
    if (status) status.textContent = 'Searching…';
    try {
      const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { Accept: 'text/html', 'X-Requested-With': 'XMLHttpRequest' },
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`Search request failed with status ${response.status}.`);
      const responseText = await response.text();
      if (state.controller !== controller) return;
      const parsed = new DOMParser().parseFromString(responseText, 'text/html');
      const replacement = parsed.querySelector(form.dataset.liveSearchTarget);
      if (!replacement) throw new Error('The search response did not contain the results region.');
      if (state.controller !== controller) return;
      const currentTarget = document.querySelector(form.dataset.liveSearchTarget);
      if (!currentTarget) throw new Error('The results region is no longer available.');
      currentTarget.replaceWith(replacement);
      syncLinkedForms(form);
      if (pushHistory) window.history.pushState({}, '', url);
      else window.history.replaceState({}, '', url);
      if (status) status.textContent = '';
      document.dispatchEvent(new CustomEvent('system:live-search-updated', {
        detail: { selector: form.dataset.liveSearchTarget },
      }));
    } catch (error) {
      if (error.name === 'AbortError') return;
      console.error('[live-search] Could not update results:', error);
      if (status) status.textContent = 'Search could not be completed. Please try again.';
    } finally {
      if (state.controller === controller) {
        const currentTarget = document.querySelector(form.dataset.liveSearchTarget);
        currentTarget?.removeAttribute('aria-busy');
      }
    }
  }

  function scheduleUpdate(form, delay = 300) {
    const state = searches.get(form);
    if (!state) return;
    clearTimeout(state.timer);
    state.controller?.abort();
    state.controller = null;
    state.timer = window.setTimeout(() => updateResults(form), delay);
  }

  searchForms.forEach((form) => {
    searches.set(form, { timer: null, controller: null });
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      const adaptivePageUrl = form.dataset.adaptivePaginationUrl;
      delete form.dataset.adaptivePaginationUrl;
      updateResults(form, adaptivePageUrl ? { pageUrl: adaptivePageUrl } : {});
    });
    form.addEventListener('input', (event) => {
      if (event.target.matches('[data-live-search-input]')) scheduleUpdate(form);
    });
    form.addEventListener('change', (event) => {
      if (event.target.matches('[data-live-search-filter], [data-live-search-sort]')) scheduleUpdate(form);
      const controls = event.target.closest('[data-system-search-controls]');
      if (controls) updateFilterIndicator(controls);
    });
  });

  document.addEventListener('change', (event) => {
    const controls = event.target.closest('[data-system-search-controls]');
    if (!controls || !event.target.matches('[data-live-search-filter], [data-live-search-sort]')) return;
    updateFilterIndicator(controls);
  });

  document.querySelectorAll('[data-system-search-controls]').forEach((controls) => {
    updateFilterIndicator(controls);
    initializeExclusiveSearchPanels(controls);
  });

  document.addEventListener('click', (event) => {
    const reset = event.target.closest('[data-live-search-reset]');
    if (!reset) return;
    const controls = reset.closest('[data-system-search-controls]');
    if (!controls) return;
    controls.querySelectorAll('[data-live-search-filter], [data-live-search-sort]').forEach((filter) => {
      const defaultValue = filter.dataset.resetValue || '';
      if (filter.value === defaultValue) return;
      filter.value = defaultValue;
      filter.dispatchEvent(new Event('change', { bubbles: true }));
    });
    const search = controls.querySelector('[data-live-search-input]');
    if (search && search.value) {
      search.value = '';
      search.dispatchEvent(new Event('input', { bubbles: true }));
    }
  });

  document.addEventListener('click', (event) => {
    const pageLink = event.target.closest('a[data-live-search-page]');
    if (!pageLink) return;
    const form = getFormForTarget(pageLink);
    if (!form) return;
    event.preventDefault();
    updateResults(form, { pageUrl: pageLink.href, pushHistory: true });
  });

  window.addEventListener('popstate', () => {
    searchForms.forEach((form) => {
      syncFormFromUrl(form, window.location.href);
      updateResults(form, { pageUrl: window.location.href });
    });
  });
});
