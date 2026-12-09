import Sortable from 'sortablejs';

function styleDetachedPreview(source, preview) {
  const sourceNodes = Array.from(source.querySelectorAll('*'));
  const previewNodes = Array.from(preview.querySelectorAll('*'));
  const hadGhostClass = source.classList.contains('sortable-ghost');
  if (hadGhostClass) source.classList.remove('sortable-ghost');

  try {
    const table = source.closest('table');
    const tableStyle = table ? window.getComputedStyle(table) : null;
    if (tableStyle) {
      ['color', 'font-family', 'font-size', 'font-weight', 'line-height', 'letter-spacing']
        .forEach((property) => {
          preview.style.setProperty(property, tableStyle.getPropertyValue(property));
        });
    }

    sourceNodes.forEach((sourceNode, index) => {
      const previewNode = previewNodes[index];
      if (!previewNode) return;
      const computed = window.getComputedStyle(sourceNode);
      for (let propertyIndex = 0; propertyIndex < computed.length; propertyIndex += 1) {
        const property = computed.item(propertyIndex);
        previewNode.style.setProperty(
          property,
          computed.getPropertyValue(property),
          computed.getPropertyPriority(property)
        );
      }
    });

    const cells = Array.from(source.children);
    preview.style.gridTemplateColumns = cells
      .map((cell) => `${cell.getBoundingClientRect().width}px`)
      .join(' ');
    Array.from(preview.children).forEach((cell) => {
      cell.style.setProperty('display', 'block', 'important');
      cell.style.setProperty('width', 'auto', 'important');
      cell.style.setProperty('height', 'auto', 'important');
      cell.style.setProperty('min-width', '0', 'important');
      cell.style.setProperty('max-width', 'none', 'important');
      cell.style.setProperty('box-sizing', 'border-box', 'important');
      cell.style.setProperty('border', '0', 'important');
      cell.style.setProperty('background', 'transparent', 'important');
    });
  } finally {
    if (hadGhostClass) source.classList.add('sortable-ghost');
  }

  preview.setAttribute('aria-hidden', 'true');
  preview.inert = true;
  preview.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
  preview.querySelectorAll('*').forEach((element) => {
    element.style.setProperty('pointer-events', 'none', 'important');
    if (element.matches('a, button, input, select, textarea, [tabindex]')) {
      element.setAttribute('tabindex', '-1');
    }
  });
}

function initializeOrganizationMemberSorting() {
  const tables = document.querySelectorAll('[data-member-order-url]');
  tables.forEach((table) => {
    const groups = Array.from(table.querySelectorAll('[data-member-order-group]'));
    const status = table.closest('.page-admin-organization-members')
      ?.querySelector('[data-position-reorder-status]');
    if (!groups.length || !status) return;

    let saving = false;
    let activeTarget = null;
    let orderBeforeDrag = null;
    const sortables = [];

    const getRows = (group) => group
      ? Array.from(group.querySelectorAll('[data-member-order-row]'))
      : [];
    const getIds = (group) => getRows(group).map((row) => row.dataset.memberOrderId);
    const getOrder = () => ({
      assignedUserIds: getIds(groups.find((group) => group.dataset.memberOrderGroup === 'assigned')),
      unassignedUserIds: getIds(groups.find((group) => group.dataset.memberOrderGroup === 'unassigned')),
    });
    const captureOrder = () => ({
      ...getOrder(),
      groupChildren: new Map(groups.map((group) => [group, Array.from(group.children)])),
    });
    const sameOrder = (left, right) => (
      left.length === right.length && left.every((id, index) => id === right[index])
    );

    function setStatus(message, isError = false) {
      status.hidden = !message;
      status.textContent = message;
      status.classList.toggle('organization-year-admin__reorder-status--error', isError);
    }

    function showToast(message, isError) {
      let container = table.closest('.page-admin-organization-members')
        ?.querySelector('[data-member-order-toast]');
      if (!container) {
        container = document.createElement('div');
        container.dataset.memberOrderToast = '';
        status.insertAdjacentElement('afterend', container);
      }
      const toast = document.createElement('div');
      toast.className = `flash ${isError ? 'flash--error' : 'flash--success'}`;
      toast.setAttribute('role', isError ? 'alert' : 'status');
      toast.setAttribute('aria-live', isError ? 'assertive' : 'polite');
      toast.setAttribute('data-dismissible-alert', '');
      const text = document.createElement('span');
      text.className = 'flash__message';
      text.textContent = message;
      toast.append(text);
      container.replaceChildren(toast);
      window.OrbitAlerts?.enhance(toast);
    }

    function restoreGroup(groupName, children) {
      const group = groups.find((item) => item.dataset.memberOrderGroup === groupName);
      if (!group || !children) return;
      children.forEach((child) => group.append(child));
    }

    function clearDropTarget() {
      activeTarget?.classList.remove('member-order-drop-target');
      activeTarget = null;
    }

    function setDropTarget(target) {
      if (activeTarget === target) return;
      clearDropTarget();
      activeTarget = target;
      activeTarget?.classList.add('member-order-drop-target');
    }

    async function saveOrder(before) {
      const after = getOrder();
      if (
        sameOrder(before.assignedUserIds, after.assignedUserIds)
        && sameOrder(before.unassignedUserIds, after.unassignedUserIds)
      ) return;
      if (saving) return;

      saving = true;
      table.setAttribute('aria-busy', 'true');
      sortables.forEach((sortable) => sortable.option('disabled', true));
      try {
        const response = await fetch(table.dataset.memberOrderUrl, {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-CSRF-Token': table.dataset.memberOrderCsrfToken,
          },
          body: JSON.stringify(after),
        });
        const contentType = response.headers.get('content-type') || '';
        const result = contentType.includes('application/json') ? await response.json() : {};
        if (!response.ok || !contentType.includes('application/json')) {
          throw new Error(result.message || `Could not save member order (HTTP ${response.status}).`);
        }
        const message = result.message || 'Member order saved.';
        setStatus(message);
        showToast(message, false);
      } catch (error) {
        restoreGroup('assigned', before.groupChildren.get(
          groups.find((group) => group.dataset.memberOrderGroup === 'assigned')
        ));
        restoreGroup('unassigned', before.groupChildren.get(
          groups.find((group) => group.dataset.memberOrderGroup === 'unassigned')
        ));
        const message = error.message || 'Could not save member order. Try again.';
        setStatus(message, true);
        showToast(message, true);
      } finally {
        table.removeAttribute('aria-busy');
        sortables.forEach((sortable) => sortable.option('disabled', false));
        saving = false;
      }
    }

    groups.forEach((group) => {
      const sortable = Sortable.create(group, {
        group: {
          name: `organization-members-${group.dataset.memberOrderGroup}`,
          pull: false,
          put: false,
        },
        animation: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 180,
        draggable: '[data-member-order-row]',
        filter: 'button:not([data-member-order-handle]), a, input, select, textarea, form, dialog',
        preventOnFilter: false,
        handle: '[data-member-order-handle]',
        forceFallback: true,
        fallbackOnBody: true,
        fallbackClass: 'organization-member-drag-overlay',
        fallbackTolerance: 6,
        ghostClass: 'sortable-ghost',
        chosenClass: 'sortable-chosen',
        dragClass: 'sortable-drag',
        onStart(event) {
          if (saving) return;
          const preview = document.body.querySelector('.organization-member-drag-overlay');
          if (preview) styleDetachedPreview(event.item, preview);
          orderBeforeDrag = captureOrder();
          clearDropTarget();
        },
        onClone(event) {
          event.clone.setAttribute('aria-hidden', 'true');
          event.clone.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
        },
        onMove(event) {
          if (!event.related?.hasAttribute('data-member-order-row')) {
            clearDropTarget();
            return false;
          }
          setDropTarget(event.related);
          return true;
        },
        async onEnd() {
          clearDropTarget();
          const previous = orderBeforeDrag;
          orderBeforeDrag = null;
          if (previous) await saveOrder(previous);
        },
      });
      sortables.push(sortable);

      group.addEventListener('keydown', async (event) => {
        const handle = event.target.closest('[data-member-order-handle]');
        if (!handle || !['ArrowUp', 'ArrowDown'].includes(event.key) || saving) return;
        const row = handle.closest('[data-member-order-row]');
        const rows = getRows(group);
        const index = rows.indexOf(row);
        const target = rows[index + (event.key === 'ArrowUp' ? -1 : 1)];
        if (!target) return;
        event.preventDefault();
        const before = captureOrder();
        if (event.key === 'ArrowUp') group.insertBefore(row, target);
        else group.insertBefore(target, row);
        await saveOrder(before);
        handle.focus();
      });
    });
  });
}

document.addEventListener('DOMContentLoaded', initializeOrganizationMemberSorting);
