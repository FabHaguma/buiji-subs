export function nextRenewal(anchor, cycle, today, paidDates = new Set()) {
  if (!anchor) return null;
  const [year, month, day] = anchor.split('-').map(Number);
  const [yearNow, monthNow] = today.split('-').map(Number);
  const step = cycle === 'yearly' ? 12 : 1;
  const monthsElapsed = (yearNow - year) * 12 + monthNow - month;
  let offset = Math.max(0, Math.floor(monthsElapsed / step)) * step;
  while (true) {
    const lastOfMonth = new Date(Date.UTC(year, month + offset, 0)).getUTCDate();
    const date = new Date(Date.UTC(year, month - 1 + offset, Math.min(day, lastOfMonth))).toISOString().slice(0, 10);
    if (date >= today && !paidDates.has(date)) return date;
    offset += step;
  }
}
