(function () {
  const departmentColors = new Map([
    ['ccs', '#E7B936'],
    ['college of computer studies', '#E7B936'],
    ['cas', '#DC4545'],
    ['college of arts and sciences', '#DC4545'],
    ['chs', '#8056B5'],
    ['college of health sciences', '#8056B5'],
    ['cthbm', '#279568'],
    ['college of tourism, hospitality and business management', '#279568'],
    ['ctde', '#2563EB'],
    ['college of technological and developmental education', '#2563EB'],
    ['cea', '#94A3B8'],
    ['college of engineering and architecture', '#94A3B8'],
  ]);
  const unassignedColor = '#CBD5E1';
  const fallbackColor = '#64748B';

  function getDepartmentColor(name) {
    const normalizedName = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
    if (normalizedName === 'unassigned') return unassignedColor;
    return departmentColors.get(normalizedName) || fallbackColor;
  }

  function sectorPath(center, radius, startAngle, endAngle, fullCircle) {
    if (fullCircle) {
      return [
        `M ${center} ${center - radius}`,
        `A ${radius} ${radius} 0 1 1 ${center} ${center + radius}`,
        `A ${radius} ${radius} 0 1 1 ${center} ${center - radius}`,
        'Z',
      ].join(' ');
    }

    const startX = center + radius * Math.cos(startAngle);
    const startY = center + radius * Math.sin(startAngle);
    const endX = center + radius * Math.cos(endAngle);
    const endY = center + radius * Math.sin(endAngle);
    const largeArc = endAngle - startAngle > Math.PI ? 1 : 0;
    return `M ${center} ${center} L ${startX} ${startY} A ${radius} ${radius} 0 ${largeArc} 1 ${endX} ${endY} Z`;
  }

  function initializeChart(container) {
    if (container.dataset.chartInitialized === 'true') return;
    container.dataset.chartInitialized = 'true';

    let departments;
    try {
      departments = JSON.parse(container.dataset.departmentChart || '[]');
    } catch (error) {
      throw new Error('The department chart data is invalid.', { cause: error });
    }

    const svg = container.querySelector('[data-department-pie]');
    const slices = container.querySelector('[data-department-pie-slices]');
    const legend = Array.from(container.querySelectorAll('[data-department-legend-index]'));
    const summary = container.querySelector('[data-department-chart-summary]');
    if (!svg || !slices || !summary) {
      throw new Error('The department chart markup is incomplete.');
    }

    const total = departments.reduce((sum, item) => sum + Number(item.userCount || 0), 0);
    if (total <= 0) {
      svg.hidden = true;
      return;
    }

    const center = 100;
    const radius = 92;
    const values = departments.map((department) => Math.max(0, Number(department.userCount) || 0));
    const totalAngle = Math.PI * 2;
    let startAngle = -Math.PI / 2;
    const paths = [];

    legend.forEach((button) => {
      const department = departments[Number(button.dataset.departmentLegendIndex)];
      if (department) {
        button.style.setProperty('--department-legend-color', getDepartmentColor(department.name));
      }
    });

    departments.forEach((department, index) => {
      const value = values[index];
      if (value <= 0) return;
      const endAngle = startAngle + (value / total) * totalAngle;
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', sectorPath(center, radius, startAngle, endAngle, value === total));
      path.setAttribute('fill', getDepartmentColor(department.name));
      path.setAttribute('stroke', 'var(--color-surface)');
      path.setAttribute('stroke-width', '2');
      path.setAttribute('role', 'button');
      path.setAttribute('tabindex', '0');
      path.setAttribute('aria-pressed', 'false');
      path.setAttribute(
        'aria-label',
        `${department.name}: ${value} users, ${Number(department.percentage).toFixed(1)} percent`
      );
      path.dataset.departmentIndex = String(index);
      slices.append(path);
      paths.push(path);
      startAngle = endAngle;
    });

    let selectedIndex = null;
    const defaultSummary = summary.textContent;

    function setActive(index) {
      paths.forEach((path) => {
        const isActive = index !== null && Number(path.dataset.departmentIndex) === index;
        path.style.opacity = index === null || isActive ? '1' : '0.55';
        path.setAttribute(
          'stroke',
          isActive ? getDepartmentColor(departments[Number(path.dataset.departmentIndex)].name) : 'var(--color-surface)'
        );
        path.setAttribute('stroke-width', isActive ? '4' : '2');
        path.setAttribute('aria-pressed', String(selectedIndex === Number(path.dataset.departmentIndex)));
      });
      legend.forEach((button) => {
        const isActive = index !== null && Number(button.dataset.departmentLegendIndex) === index;
        button.classList.toggle('is-active', isActive);
        button.setAttribute('aria-pressed', String(selectedIndex === Number(button.dataset.departmentLegendIndex)));
      });

      if (index === null) {
        summary.style.setProperty('--department-active-color', 'var(--color-border)');
        summary.textContent = defaultSummary;
        return;
      }
      const department = departments[index];
      if (!department) return;
      summary.style.setProperty('--department-active-color', getDepartmentColor(department.name));
      summary.textContent = `${department.name}: ${department.userCount} users (${Number(department.percentage).toFixed(1)}%).`;
    }

    function toggleSelection(index) {
      selectedIndex = selectedIndex === index ? null : index;
      setActive(selectedIndex);
    }

    paths.forEach((path) => {
      const index = Number(path.dataset.departmentIndex);
      path.addEventListener('mouseenter', () => setActive(index));
      path.addEventListener('mouseleave', () => setActive(selectedIndex));
      path.addEventListener('focus', () => setActive(index));
      path.addEventListener('blur', () => setActive(selectedIndex));
      path.addEventListener('click', () => toggleSelection(index));
      path.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleSelection(index);
      });
    });

    legend.forEach((button) => {
      const index = Number(button.dataset.departmentLegendIndex);
      button.addEventListener('mouseenter', () => setActive(index));
      button.addEventListener('mouseleave', () => setActive(selectedIndex));
      button.addEventListener('focus', () => setActive(index));
      button.addEventListener('blur', () => setActive(selectedIndex));
      button.addEventListener('click', () => toggleSelection(index));
    });
  }

  document.querySelectorAll('[data-department-chart]').forEach(initializeChart);
})();
