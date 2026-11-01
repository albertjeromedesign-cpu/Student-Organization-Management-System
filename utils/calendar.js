function normalizeCalendarMonth(value) {
  if (value === undefined || value === '') return new Date().toISOString().slice(0, 7);
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return null;
  return value;
}

function shiftCalendarMonth(month, offset) {
  const [year, monthNumber] = month.split('-').map(Number);
  return new Date(Date.UTC(year, monthNumber - 1 + offset, 1)).toISOString().slice(0, 7);
}

function buildCalendarCells(month, items, dateField = 'calendar_date') {
  const [year, monthNumber] = month.split('-').map(Number);
  const firstDay = new Date(Date.UTC(year, monthNumber - 1, 1)).getUTCDay();
  const dayCount = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  const byDate = new Map();
  for (const item of items) {
    const date = item[dateField];
    if (!byDate.has(date)) byDate.set(date, []);
    byDate.get(date).push(item);
  }
  return [
    ...Array(firstDay).fill(null),
    ...Array.from({ length: dayCount }, (_, index) => {
      const day = index + 1;
      const date = `${month}-${String(day).padStart(2, '0')}`;
      return { day, date, items: byDate.get(date) || [] };
    }),
  ];
}

module.exports = { normalizeCalendarMonth, shiftCalendarMonth, buildCalendarCells };
