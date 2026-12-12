// NYSE trading calendar (weekends + full-day holidays). Extend HOLIDAYS each year.
import { iso, toDate, DAY } from './util.js';

export const HOLIDAYS = new Set([
  // 2024
  '2024-01-01', '2024-01-15', '2024-02-19', '2024-03-29', '2024-05-27', '2024-06-19', '2024-07-04', '2024-09-02', '2024-11-28', '2024-12-25',
  // 2025
  '2025-01-01', '2025-01-09', '2025-01-20', '2025-02-17', '2025-04-18', '2025-05-26', '2025-06-19', '2025-07-04', '2025-09-01', '2025-11-27', '2025-12-25',
  // 2026
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  // 2027
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
]);

export function isTradingDay(d) {
  const dow = toDate(d).getUTCDay();
  return dow !== 0 && dow !== 6 && !HOLIDAYS.has(iso(toDate(d)));
}
export function nextTradingDay(d) {
  let t = toDate(d).getTime() + DAY;
  while (!isTradingDay(iso(t))) t += DAY;
  return iso(t);
}
export function prevTradingDay(d) {
  let t = toDate(d).getTime() - DAY;
  while (!isTradingDay(iso(t))) t -= DAY;
  return iso(t);
}
/** Trading days strictly after `from`, up to and including `to`. */
export function tradingDaysBetween(from, to) {
  let n = 0, t = toDate(from).getTime() + DAY;
  const end = toDate(to).getTime();
  for (; t <= end; t += DAY) if (isTradingDay(iso(t))) n++;
  return n;
}
/** Current date/time in New York as { date: 'YYYY-MM-DD', hhmm: 'HH:MM', dow }. */
export function nowET(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short',
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hhmm: `${p.hour}:${p.minute}`, dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}
// NYSE scheduled 1 pm closes. Extend alongside HOLIDAYS.
const shortSessions = new Set(['2024-07-03', '2024-11-29', '2024-12-24',
  '2025-07-03', '2025-11-28', '2025-12-24', '2026-11-27', '2026-12-24', '2027-11-26']);
const closeET = date => shortSessions.has(date) ? '13:00' : '16:00';

export function marketOpen(now = new Date()) {
  const { date, hhmm } = nowET(now);
  return isTradingDay(date) && hhmm >= '09:30' && hhmm < closeET(date);
}

export function lastCompletedSession(now = new Date()) {
  const { date, hhmm } = nowET(now);
  if (isTradingDay(date) && hhmm >= closeET(date)) return date;
  return prevTradingDay(date);
}
