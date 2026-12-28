const dayMs = 86_400_000;
const pad = (value: number) => String(value).padStart(2, '0');

export function localDay(now: Date): string {
  return [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
}

export function nextDayDelay(now: Date) {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1, next.getTime() - now.getTime() + 20);
}

// First days of lunar month one. Some ICU builds are a day late in 2027 and 2030.
// Hong Kong Observatory, https://www.hko.gov.hk/en/gts/time/conversion.htm
const springFestival: Readonly<Partial<Record<number, string>>> = {
  2024: '02-10', 2025: '01-29', 2026: '02-17', 2027: '02-06', 2028: '01-26',
  2029: '02-13', 2030: '02-03', 2031: '01-23', 2032: '02-11', 2033: '01-31',
  2034: '02-19', 2035: '02-08', 2036: '01-28', 2037: '02-15', 2038: '02-04',
  2039: '01-24', 2040: '02-12', 2041: '02-01', 2042: '01-22', 2043: '02-10',
  2044: '01-30', 2045: '02-17', 2046: '02-06', 2047: '01-26', 2048: '02-14',
  2049: '02-02', 2050: '01-23',
};

function isSpringFestival(date: string) {
  const year = Number(date.slice(0, 4));
  const known = springFestival[year];
  // Count civil days, independently of local DST or a date-line offset.
  if (known) {
    const distance = (Date.parse(date) - Date.parse(year + '-' + known)) / dayMs;
    return distance >= -1 && distance <= 14;
  }
  try {
    const lunar = new Intl.DateTimeFormat('en-u-ca-chinese-nu-latn', {
      timeZone: 'UTC', month: 'numeric', day: 'numeric',
    });
    if (lunar.resolvedOptions().calendar !== 'chinese') return false;
    const instant = Date.parse(date);
    const isDay = (time: number, last: number) => {
      const parts = lunar.formatToParts(time);
      return parts.find(part => part.type === 'month')?.value === '1' &&
        Number(parts.find(part => part.type === 'day')?.value) <= last;
    };
    return isDay(instant, 15) || isDay(instant + dayMs, 1);
  } catch {
    return false;
  }
}

export function calendarDay(date: string): 'winter' | 'lunar' | 'studio' {
  const day = date.slice(5);
  if (day >= '12-15' || day <= '01-02') return 'winter';
  if (day >= '01-20' && day <= '03-06' && isSpringFestival(date)) return 'lunar';
  return 'studio';
}
