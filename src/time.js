// Time handling. Every instant is stored as an ISO string in UTC; every instant a
// person reads is shown in WIB (Asia/Jakarta, UTC+7, no daylight saving).

export const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;
export const MINUTE_MS = 60 * 1000;

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export class TimeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TimeError';
  }
}

function pad2(value) {
  return String(value).padStart(2, '0');
}

// The wall clock in Jakarta for a given instant, read off the UTC fields of a
// shifted date so it never depends on the machine's own timezone.
export function wibParts(date) {
  const shifted = new Date(date.getTime() + WIB_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    weekday: shifted.getUTCDay(),
  };
}

// Accepts "2026-12-20T19:30", "2026-12-20 19:30", "2026-12-20T19:30:00" or
// "2026-12-20" and reads it as Jakarta wall-clock time.
export function parseWib(input) {
  if (typeof input !== 'string') {
    throw new TimeError('a time has to be a string like 2026-12-20T19:30');
  }
  const match = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!match) {
    throw new TimeError(`cannot read the time "${input}"; write it as 2026-12-20T19:30, Jakarta time`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4] ?? '00');
  const minute = Number(match[5] ?? '00');
  const second = Number(match[6] ?? '00');
  const instant = new Date(Date.UTC(year, month - 1, day, hour - 7, minute, second));
  const back = wibParts(instant);
  const roundTrips = back.year === year && back.month === month && back.day === day && back.hour === hour && back.minute === minute && back.second === second;
  if (!roundTrips) {
    throw new TimeError(`"${input}" is not a real date and time`);
  }
  return instant;
}

// "Sat 20 Dec 2026, 19:30 WIB"
export function formatWib(date) {
  const parts = wibParts(date);
  return `${WEEKDAYS[parts.weekday]} ${parts.day} ${MONTHS[parts.month - 1]} ${parts.year}, ${pad2(parts.hour)}:${pad2(parts.minute)} WIB`;
}

// "2026-12-20T19:30", the shape he types.
export function toWibStamp(date) {
  const parts = wibParts(date);
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}T${pad2(parts.hour)}:${pad2(parts.minute)}`;
}

export function addMinutes(date, minutes) {
  return new Date(date.getTime() + minutes * MINUTE_MS);
}

export function addDays(date, days) {
  return new Date(date.getTime() + days * 24 * 60 * MINUTE_MS);
}

// The first configured slot strictly after `date`, searched over the next eight
// Jakarta days. Slots are "HH:MM" strings in WIB.
export function nextSlotAfter(date, slots) {
  if (!Array.isArray(slots) || slots.length === 0) {
    throw new TimeError('no posting slots are configured');
  }
  const ordered = [...slots].sort();
  const start = wibParts(date);
  // Every day carries every configured slot, so one of the next nine days always has one after
  // `date`. The candidates are built first and the first one after `date` is the answer.
  const candidates = [];
  for (let offset = 0; offset <= 8; offset += 1) {
    const day = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const stamp = `${day.getUTCFullYear()}-${pad2(day.getUTCMonth() + 1)}-${pad2(day.getUTCDate())}`;
    for (const slot of ordered) {
      candidates.push(parseWib(`${stamp}T${slot}`));
    }
  }
  return candidates.find((candidate) => candidate.getTime() > date.getTime());
}

// Minutes between two instants, rounded to whole minutes.
export function minutesBetween(from, to) {
  return Math.round((to.getTime() - from.getTime()) / MINUTE_MS);
}
