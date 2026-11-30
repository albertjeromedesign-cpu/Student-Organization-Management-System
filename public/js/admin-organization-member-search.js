document.addEventListener('DOMContentLoaded', () => {
  document.querySelectorAll('[data-member-search-form]').forEach((form) => {
    const search = form.querySelector('[data-member-search]');
    const input = form.querySelector('[data-member-search-input]');
    const selectedUserId = form.querySelector('[data-selected-user-id]');
    const clearButton = form.querySelector('[data-clear-account]');
    const results = form.querySelector('[data-search-results]');
    const status = form.querySelector('[data-search-status]');
    if (!search || !input || !selectedUserId || !clearButton || !results || !status) return;

    let debounceTimer;
    let activeRequest;
    let accounts = [];
    let activeIndex = -1;

    const closeResults = () => {
      results.hidden = true;
      results.replaceChildren();
      activeIndex = -1;
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
    };

    const showMessage = (message) => {
      results.replaceChildren();
      const item = document.createElement('div');
      item.className = 'admin-member-search__message';
      item.setAttribute('role', 'status');
      item.textContent = message;
      results.append(item);
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };

    const selectAccount = (account) => {
      selectedUserId.value = account.id;
      input.value = `${account.fullName} — ${account.email}`;
      input.setCustomValidity('');
      clearButton.hidden = false;
      status.textContent = 'Selected account';
      closeResults();
    };

    const updateActiveOption = () => {
      const options = results.querySelectorAll('[role="option"]');
      options.forEach((option, index) => {
        const active = index === activeIndex;
        option.setAttribute('aria-selected', String(active));
        if (active) {
          input.setAttribute('aria-activedescendant', option.id);
          option.scrollIntoView({ block: 'nearest' });
        }
      });
    };

    const renderAccounts = (items) => {
      accounts = items;
      activeIndex = -1;
      results.replaceChildren();
      if (!items.length) {
        showMessage('No matching accounts found.');
        return;
      }

      items.forEach((account, index) => {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'admin-member-search__option';
        option.id = `organization-member-account-option-${index}`;
        option.setAttribute('role', 'option');
        option.setAttribute('aria-selected', 'false');
        const fullName = document.createElement('span');
        fullName.textContent = account.fullName;
        const email = document.createElement('span');
        email.textContent = account.email;
        option.append(fullName, email);
        option.addEventListener('mousedown', (event) => event.preventDefault());
        option.addEventListener('click', () => selectAccount(account));
        results.append(option);
      });
      results.hidden = false;
      input.setAttribute('aria-expanded', 'true');
    };

    const searchAccounts = async (term) => {
      if (activeRequest) activeRequest.abort();
      const request = new AbortController();
      activeRequest = request;
      status.textContent = '';
      accounts = [];
      activeIndex = -1;
      showMessage('Searching accounts…');
      try {
        const response = await fetch(`${search.dataset.searchUrl}?q=${encodeURIComponent(term)}`, {
          headers: { Accept: 'application/json' },
          signal: request.signal,
        });
        const payload = await response.json();
        if (activeRequest !== request) return;
        if (!response.ok) throw new Error(payload.message || 'Account search failed.');
        renderAccounts(Array.isArray(payload.accounts) ? payload.accounts : []);
      } catch (error) {
        if (error.name === 'AbortError' || activeRequest !== request) return;
        showMessage(error.message || 'Account search failed. Try again.');
      }
    };

    input.addEventListener('input', () => {
      selectedUserId.value = '';
      clearButton.hidden = true;
      status.textContent = '';
      accounts = [];
      activeIndex = -1;
      if (activeRequest) activeRequest.abort();
      window.clearTimeout(debounceTimer);
      const term = input.value.trim();
      if (term.length < 2) {
        closeResults();
        return;
      }
      debounceTimer = window.setTimeout(() => searchAccounts(term), 250);
    });

    input.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowDown' && !results.hidden && accounts.length) {
        event.preventDefault();
        activeIndex = Math.min(activeIndex + 1, accounts.length - 1);
        updateActiveOption();
      } else if (event.key === 'ArrowUp' && !results.hidden && accounts.length) {
        event.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
        updateActiveOption();
      } else if (event.key === 'Enter' && activeIndex >= 0 && accounts[activeIndex]) {
        event.preventDefault();
        selectAccount(accounts[activeIndex]);
      } else if (event.key === 'Escape') {
        closeResults();
      }
    });

    clearButton.addEventListener('click', () => {
      selectedUserId.value = '';
      input.value = '';
      input.setCustomValidity('');
      clearButton.hidden = true;
      status.textContent = '';
      closeResults();
      input.focus();
    });

    search.addEventListener('focusout', (event) => {
      if (!search.contains(event.relatedTarget)) closeResults();
    });

    document.addEventListener('click', (event) => {
      if (!search.contains(event.target)) closeResults();
    });

    form.addEventListener('submit', (event) => {
      if (!selectedUserId.value) {
        event.preventDefault();
        input.setCustomValidity('Choose an account from the search results.');
        input.reportValidity();
      } else {
        input.setCustomValidity('');
      }
    });
    input.addEventListener('input', () => input.setCustomValidity(''));
  });
});
