(() => {
  const menus = document.querySelectorAll('[data-branched-menu]');
  if (!menus.length) return;

  menus.forEach((menu) => {
    const marker = menu.querySelector('.branched-menu__marker');
    let updateQueued = false;

    const updateConnectors = () => {
      menu.querySelectorAll('[data-branched-tree]').forEach((tree) => {
        const items = [...tree.children].filter((child) =>
          child.classList.contains('branched-menu__item')
        );
        const previous = tree.querySelector('.branched-menu__connectors');
        if (previous) previous.remove();
        if (!items.length) return;

        const width = Math.max(tree.clientWidth, 1);
        const height = Math.max(tree.scrollHeight, 1);
        const firstY = items[0].offsetTop + items[0].offsetHeight / 2;
        const lastY = items[items.length - 1].offsetTop + items[items.length - 1].offsetHeight / 2;
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('class', 'branched-menu__connectors');
        svg.setAttribute('aria-hidden', 'true');
        svg.setAttribute('width', String(width));
        svg.setAttribute('height', String(height));
        svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

        const trunk = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        trunk.setAttribute('class', 'branched-menu__connector');
        trunk.setAttribute('d', `M 5 ${firstY} V ${lastY}`);
        svg.append(trunk);

        items.forEach((item) => {
          const centerY = item.offsetTop + item.offsetHeight / 2;
          const branch = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          branch.setAttribute(
            'class',
            `branched-menu__connector${item.hasAttribute('aria-current') ? ' branched-menu__connector--active' : ''}`
          );
          branch.setAttribute('d', `M 5 ${centerY} C 5 ${centerY}, 10 ${centerY}, 15 ${centerY}`);
          svg.append(branch);
        });

        tree.prepend(svg);
      });
    };

    const updateMarker = () => {
      if (!marker) return;
      const activeItem = menu.querySelector('.branched-menu__item[aria-current="page"]');
      if (!activeItem) {
        marker.removeAttribute('data-visible');
        return;
      }

      const section = activeItem.closest('[data-branched-section]');
      const target = section && !section.hasAttribute('data-open')
        ? section.querySelector('[data-branched-toggle]')
        : activeItem;
      const menuRect = menu.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      marker.style.top = `${targetRect.top - menuRect.top + targetRect.height / 2 - marker.offsetHeight / 2}px`;
      marker.setAttribute('data-visible', '');
    };

    const update = () => {
      updateQueued = false;
      updateConnectors();
      updateMarker();
    };

    const scheduleUpdate = () => {
      if (updateQueued) return;
      updateQueued = true;
      window.requestAnimationFrame(update);
    };

    menu.querySelectorAll('[data-branched-toggle]').forEach((toggle) => {
      const section = toggle.closest('[data-branched-section]');
      const body = section && section.querySelector('.branched-menu__body');
      if (!section || !body) return;
      body.inert = !section.hasAttribute('data-open');

      toggle.addEventListener('click', () => {
        const expanded = toggle.getAttribute('aria-expanded') !== 'true';
        toggle.setAttribute('aria-expanded', String(expanded));
        section.toggleAttribute('data-open', expanded);
        body.inert = !expanded;
        scheduleUpdate();
      });
    });

    menu.addEventListener('transitionend', scheduleUpdate);
    window.addEventListener('resize', scheduleUpdate);

    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(scheduleUpdate);
      observer.observe(menu);
      menu.querySelectorAll('[data-branched-tree]').forEach((tree) => observer.observe(tree));
    }

    scheduleUpdate();
  });
})();
