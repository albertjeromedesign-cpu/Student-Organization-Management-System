(function (root) {
  function applyStudentMyEventsFilter(items, filter, emptyMessage) {
    let visibleCount = 0;
    for (const item of items) {
      const key = filter === 'registered'
        ? 'eventRegistered'
        : filter === 'interested'
          ? 'eventInterested'
          : filter === 'attended'
            ? 'eventAttended'
            : null;
      const visible = !key || item.dataset[key] === 'true';
      item.hidden = !visible;
      if (visible) visibleCount += 1;
    }
    if (emptyMessage) emptyMessage.hidden = visibleCount > 0;
    return visibleCount;
  }

  function toggleStudentMyEventsAttendancePanel(button, panel) {
    const expanded = button.getAttribute('aria-expanded') === 'true';
    button.setAttribute('aria-expanded', String(!expanded));
    panel.hidden = expanded;
    return !expanded;
  }

  function selectStudentMyEventsDay(buttons, panels, selectedDate, selectedButton) {
    const selectedIndex = selectedButton.dataset.dayIndex;
    for (const button of buttons) {
      button.setAttribute('aria-pressed', String(button === selectedButton));
    }
    for (const panel of panels) {
      panel.hidden = panel.dataset.dayIndex !== selectedIndex;
    }
    if (selectedDate) {
      selectedDate.textContent = selectedButton.dataset.dateLabel;
      selectedDate.setAttribute('datetime', selectedButton.dataset.dateKey);
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      applyStudentMyEventsFilter,
      selectStudentMyEventsDay,
      toggleStudentMyEventsAttendancePanel,
    };
  }

  if (!root.document) return;

  const myEvents = root.document.querySelector('[data-student-my-events]');
  if (!myEvents) return;

  const filterButtons = Array.from(myEvents.querySelectorAll('[data-my-events-filter]'));
  const eventItems = Array.from(myEvents.querySelectorAll('[data-my-events-list] > li'));
  const filterEmptyMessage = myEvents.querySelector('[data-my-events-filter-empty]');

  for (const button of filterButtons) {
    button.addEventListener('click', () => {
      for (const candidate of filterButtons) {
        candidate.setAttribute('aria-pressed', String(candidate === button));
      }
      applyStudentMyEventsFilter(eventItems, button.dataset.myEventsFilter, filterEmptyMessage);
    });
  }

  for (const item of eventItems) {
    const toggle = item.querySelector('[data-my-event-attendance-toggle]');
    const panel = item.querySelector('[data-my-event-attendance-panel]');
    if (toggle && panel) {
      toggle.addEventListener('click', () => toggleStudentMyEventsAttendancePanel(toggle, panel));
    }

    const dayButtons = Array.from(item.querySelectorAll('[data-my-event-attendance-day]'));
    const dayPanels = Array.from(item.querySelectorAll('[data-my-event-attendance-day-panel]'));
    const selectedDate = item.querySelector('[data-my-event-attendance-selected-date]');
    for (const dayButton of dayButtons) {
      dayButton.addEventListener('click', () => {
        selectStudentMyEventsDay(dayButtons, dayPanels, selectedDate, dayButton);
      });
    }
  }
})(globalThis);
