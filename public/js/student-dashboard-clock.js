(function (root) {
  function getDashboardClockLabels(date) {
    const currentDate = date || new Date();
    const dateFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      weekday: 'long',
      month: 'long',
      day: 'numeric',
    });
    const timeFormatter = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Manila',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    const timeParts = timeFormatter.formatToParts(currentDate);
    const hour = Number(timeParts.find((part) => part.type === 'hour').value);
    const greeting = hour >= 5 && hour < 12
      ? 'Good morning,'
      : hour >= 12 && hour < 18
        ? 'Good afternoon,'
        : 'Good evening,';

    return {
      date: dateFormatter.format(currentDate),
      greeting,
    };
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { getDashboardClockLabels };
  }

  if (!root.document) return;

  const greetingElement = root.document.querySelector('[data-dashboard-greeting]');
  const dateElement = root.document.querySelector('[data-dashboard-date]');
  if (!greetingElement || !dateElement) return;

  function updateDashboardClock() {
    const labels = getDashboardClockLabels(new Date());
    greetingElement.textContent = labels.greeting;
    dateElement.textContent = labels.date;
  }

  function scheduleDashboardClockUpdate() {
    const delayUntilNextMinute = 60000 - (Date.now() % 60000) + 25;
    root.setTimeout(() => {
      updateDashboardClock();
      scheduleDashboardClockUpdate();
    }, delayUntilNextMinute);
  }

  updateDashboardClock();
  scheduleDashboardClockUpdate();
  root.document.addEventListener('visibilitychange', () => {
    if (!root.document.hidden) updateDashboardClock();
  });
})(globalThis);
