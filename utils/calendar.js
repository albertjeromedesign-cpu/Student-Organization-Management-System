function normalizeCalendarMonth(value, currentDate = new Date()) {
  if (value === undefined || value === '') {
    return `${currentDate.getFullYear()}-${String(currentDate.getMonth() + 1).padStart(2, '0')}`;
  }
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  return value;
}

function shiftCalendarMonth(month, offset) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
}

function normalizeCalendarDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value ? null : value;
}

function shiftCalendarDate(dateString, offset) {
  const [year, month, day] = dateString.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + offset));
  return date.toISOString().slice(0, 10);
}

function startOfCalendarWeek(dateString) {
  const date = normalizeCalendarDate(dateString);
  if (!date) return null;
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return shiftCalendarDate(date, -weekday);
}

function buildCalendarCells(month, items, dateField = 'calendar_date') {
  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const lastDate = `${month}-${String(dayCount).padStart(2, '0')}`;
  const lastWeekday = new Date(`${lastDate}T00:00:00Z`).getUTCDay();
  const gridStart = shiftCalendarDate(`${month}-01`, -firstDay);
  const totalDays = firstDay + dayCount + (6 - lastWeekday);
  const byDate = new Map();
  for (const item of items) {
    const date = item[dateField];
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(item);
  }
  return Array.from({ length: totalDays }, (_, index) => {
    const date = shiftCalendarDate(gridStart, index);
    return {
      day: Number(date.slice(-2)),
      date,
      isCurrentMonth: date.slice(0, 7) === month,
      items: byDate.get(date) || [],
    };
  });
}

function buildCalendarWeekCells(weekStart, items, dateField = 'calendar_date') {
  const start = normalizeCalendarDate(weekStart);
  if (!start) return [];
  const byDate = new Map();
  for (const item of items) {
    const date = item[dateField];
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(item);
  }
  return Array.from({ length: 7 }, (_, index) => {
    const date = shiftCalendarDate(start, index);
    return {
      day: Number(date.slice(-2)),
      date,
      items: byDate.get(date) || [],
    };
  });
}

module.exports = {
  normalizeCalendarMonth,
  shiftCalendarMonth,
  normalizeCalendarDate,
  shiftCalendarDate,
  startOfCalendarWeek,
  buildCalendarCells,
  buildCalendarWeekCells,
};
