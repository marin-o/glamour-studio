// Deterministic bilingual date/time labels for the booking flows.
//
// These labels render on the server and again during client hydration, so
// they must not depend on the runtime's Intl locale data: browsers without
// Macedonian data silently fall back to English and cause hydration
// mismatches. Numeric parts come from Intl with a fixed `en-GB` locale and an
// explicit time zone (always available); names come from the tables below,
// which mirror the Node/ICU `mk-MK` and `en-GB` output.

const SKOPJE_TIME_ZONE = 'Europe/Skopje';

const NAMES = Object.freeze({
  mk: Object.freeze({
    weekdayShort: ['нед.', 'пон.', 'вто.', 'сре.', 'чет.', 'пет.', 'саб.'],
    weekdayLong: ['недела', 'понеделник', 'вторник', 'среда', 'четврток', 'петок', 'сабота'],
    monthShort: ['јан.', 'фев.', 'мар.', 'апр.', 'мај', 'јун.', 'јул.', 'авг.', 'сеп.', 'окт.', 'ное.', 'дек.'],
    monthLong: ['јануари', 'февруари', 'март', 'април', 'мај', 'јуни', 'јули', 'август', 'септември', 'октомври', 'ноември', 'декември'],
  }),
  en: Object.freeze({
    weekdayShort: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'],
    weekdayLong: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    monthShort: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'],
    monthLong: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
  }),
});

const names = (language) => (language === 'mk' ? NAMES.mk : NAMES.en);
const pad2 = (value) => String(value).padStart(2, '0');

let skopjeFormatter;
function skopjePartsFormatter() {
  skopjeFormatter ??= new Intl.DateTimeFormat('en-GB', {
    timeZone: SKOPJE_TIME_ZONE,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  });
  return skopjeFormatter;
}

function withWeekday(year, month, day) {
  const weekday = new Date(Date.UTC(year, month - 1, day, 12)).getUTCDay();
  return { year, month, day, weekday };
}

/** Calendar parts of a plain `YYYY-MM-DD` value, or null when invalid. */
export function plainDateParts(value) {
  const match = typeof value === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value) : null;
  if (!match) return null;
  const [year, month, day] = match.slice(1).map(Number);
  const check = new Date(Date.UTC(year, month - 1, day, 12));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return withWeekday(year, month, day);
}

/** Wall-clock parts of an instant in Europe/Skopje, or null when invalid. */
export function skopjeParts(instant) {
  const date = new Date(instant);
  if (Number.isNaN(date.valueOf())) return null;
  const values = Object.fromEntries(
    skopjePartsFormatter().formatToParts(date).map((part) => [part.type, part.value]),
  );
  const parts = withWeekday(Number(values.year), Number(values.month), Number(values.day));
  return { ...parts, hour: Number(values.hour) % 24, minute: Number(values.minute) };
}

/** Short weekday of a plain date: "пет." / "Fri". */
export function formatWeekdayShort(value, language) {
  const parts = plainDateParts(value);
  return parts ? names(language).weekdayShort[parts.weekday] : '';
}

/** Day and short month of a plain date: "18 дек." / "18 Dec". */
export function formatDayMonthShort(value, language) {
  const parts = plainDateParts(value);
  return parts ? `${parts.day} ${names(language).monthShort[parts.month - 1]}` : '';
}

function longDate(parts, language) {
  const table = names(language);
  const weekday = table.weekdayLong[parts.weekday];
  const dayMonth = `${parts.day} ${table.monthLong[parts.month - 1]}`;
  return language === 'mk' ? `${weekday}, ${dayMonth}` : `${weekday} ${dayMonth}`;
}

/** Long plain date: "петок, 18 декември" / "Friday 18 December". */
export function formatPlainDateLong(value, language) {
  const parts = plainDateParts(value);
  return parts ? longDate(parts, language) : '';
}

/** 24-hour Skopje time of an instant: "08:05" (same in both languages). */
export function formatSkopjeTime(instant) {
  const parts = skopjeParts(instant);
  return parts ? `${pad2(parts.hour)}:${pad2(parts.minute)}` : '';
}

/** Skopje hour (0–23) of an instant. */
export function skopjeHourOf(instant) {
  return skopjeParts(instant)?.hour ?? 0;
}

/** Full Skopje appointment label: "петок, 18 декември, во 08:05" / "Friday 18 December at 08:05". */
export function formatSkopjeDateTime(instant, language) {
  const parts = skopjeParts(instant);
  if (!parts) return '';
  const time = `${pad2(parts.hour)}:${pad2(parts.minute)}`;
  return language === 'mk' ? `${longDate(parts, 'mk')}, во ${time}` : `${longDate(parts, 'en')} at ${time}`;
}
