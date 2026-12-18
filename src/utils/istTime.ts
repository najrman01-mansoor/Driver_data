const IST_TIMEZONE = 'Asia/Kolkata';

/**
 * Returns today's date in YYYY-MM-DD format in Asia/Kolkata timezone (for <input type="date">).
 */
export function getTodayISTInputDate(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());

  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

/**
 * Converts YYYY-MM-DD to Indian date format DD-MM-YYYY.
 */
export function formatToIndianDate(isoDate: string): string {
  const match = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return isoDate;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/**
 * Captures current timestamp in Asia/Kolkata (IST) both as a readable Indian format
 * (DD-MM-YYYY HH:mm:ss IST) and ISO-8601 with +05:30 offset.
 */
export function getCurrentISTTimestamp(date = new Date()): {
  displayIST: string;
  isoIST: string;
  compact: string;
} {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '00';
  const day = get('day');
  const month = get('month');
  const year = get('year');
  const hour = get('hour') === '24' ? '00' : get('hour');
  const minute = get('minute');
  const second = get('second');

  return {
    displayIST: `${day}-${month}-${year} ${hour}:${minute}:${second} IST`,
    isoIST: `${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`,
    compact: `${year}${month}${day}_${hour}${minute}${second}`,
  };
}

/**
 * Generates a unique submission ID per dispatch form attempt to prevent duplicates.
 */
export function generateSubmissionId(): string {
  const { compact } = getCurrentISTTimestamp();
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().slice(0, 6).toUpperCase()
      : Math.random().toString(36).slice(2, 8).toUpperCase();
  return `SD-${compact.replace('_', '-')}-${rand}`;
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
