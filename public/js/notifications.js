document.addEventListener('DOMContentLoaded', () => {
  const button = document.querySelector('[data-notification-load-more]');
  const groupsRoot = document.querySelector('[data-notification-groups]');
  if (!button || !groupsRoot) return;

  const status = document.querySelector('[data-notification-load-status]');
  const errorMessage = document.querySelector('[data-notification-load-error]');
  const errorText = errorMessage?.querySelector('[data-alert-message]');
  const loadedIds = new Set(
    Array.from(groupsRoot.querySelectorAll('[data-notification-id]'))
      .map((notification) => notification.dataset.notificationId)
  );
  let loading = false;

  button.addEventListener('click', async () => {
    if (loading) return;

    const cursorCreatedAt = button.dataset.cursorCreatedAt;
    const cursorId = button.dataset.cursorId;
    if (!cursorCreatedAt || !cursorId) {
      if (errorMessage) {
        errorText.textContent = 'Could not load additional notifications. Please try again.';
        errorMessage.hidden = false;
      }
      return;
    }

    loading = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = 'Loading…';
    if (status) {
      status.textContent = 'Loading more notifications…';
      status.hidden = false;
    }
    if (errorMessage) errorMessage.hidden = true;

    try {
      const url = new URL(button.dataset.loadMoreUrl, window.location.href);
      url.searchParams.set('cursorCreatedAt', cursorCreatedAt);
      url.searchParams.set('cursorId', cursorId);

      const response = await fetch(url, {
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`Notification request failed with status ${response.status}.`);
      const data = await response.json();
      if (!data || typeof data.html !== 'string' || typeof data.hasMore !== 'boolean') {
        throw new Error('Notification response was invalid.');
      }
      if (data.hasMore && (
        !data.nextCursor ||
        typeof data.nextCursor.createdAt !== 'string' ||
        typeof data.nextCursor.id !== 'string' ||
        (data.nextCursor.createdAt === cursorCreatedAt && data.nextCursor.id === cursorId)
      )) {
        throw new Error('Notification response did not contain a valid next cursor.');
      }

      const parsed = new DOMParser().parseFromString(data.html, 'text/html');
      const incomingRoot = parsed.querySelector('[data-notification-groups]');
      if (!incomingRoot) throw new Error('Notification response did not contain grouped notifications.');

      const allowedGroups = new Set(['today', 'yesterday', 'this-week', 'earlier']);
      const existingGroups = new Map(
        Array.from(groupsRoot.querySelectorAll('[data-notification-group]'))
          .map((group) => [group.dataset.notificationGroup, group])
      );
      const pendingIds = new Set();
      const groupUpdates = [];

      for (const incomingGroup of incomingRoot.querySelectorAll('[data-notification-group]')) {
        const key = incomingGroup.dataset.notificationGroup;
        const incomingGrid = incomingGroup.querySelector('[data-notification-group-grid]');
        if (!allowedGroups.has(key) || !incomingGrid) {
          throw new Error('Notification response contained an invalid date group.');
        }

        const existingGroup = existingGroups.get(key);
        const existingGrid = existingGroup?.querySelector('[data-notification-group-grid]');
        if (existingGroup && !existingGrid) {
          throw new Error('The notification date group is incomplete.');
        }
        const stagedCards = [];
        for (const card of incomingGrid.children) {
          const id = card.dataset.notificationId;
          if (!id) throw new Error('Notification response contained an item without an ID.');
          if (loadedIds.has(id) || pendingIds.has(id)) continue;
          pendingIds.add(id);
          stagedCards.push(card);
        }

        if (stagedCards.length) {
          groupUpdates.push({
            key,
            existingGroup,
            existingGrid,
            incomingGroup,
            incomingGrid,
            stagedCards,
          });
        }
      }

      for (const update of groupUpdates) {
        if (update.existingGroup) {
          update.existingGrid.append(...update.stagedCards);
        } else {
          const newGroup = update.incomingGroup.cloneNode(false);
          const newGrid = update.incomingGrid.cloneNode(false);
          const heading = update.incomingGroup.querySelector('h2');
          if (heading) newGroup.append(heading);
          newGrid.append(...update.stagedCards);
          newGroup.append(newGrid);
          groupsRoot.append(newGroup);
          existingGroups.set(update.key, newGroup);
        }
      }
      pendingIds.forEach((id) => loadedIds.add(id));

      if (data.hasMore) {
        button.dataset.cursorCreatedAt = data.nextCursor.createdAt;
        button.dataset.cursorId = data.nextCursor.id;
      } else {
        button.hidden = true;
        delete button.dataset.cursorCreatedAt;
        delete button.dataset.cursorId;
      }
    } catch (error) {
      console.error('[notifications] Could not load more notifications:', error);
      if (errorMessage) {
        errorText.textContent = 'Could not load additional notifications. Please try again.';
        errorMessage.hidden = false;
      }
    } finally {
      loading = false;
      button.disabled = false;
      button.removeAttribute('aria-busy');
      if (!button.hidden) button.textContent = 'Load More';
      if (status) status.hidden = true;
    }
  });
});
