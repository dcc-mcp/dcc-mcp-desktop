import { describe, expect, it } from 'vitest';
import { calendarDay, localDay, nextDayDelay } from './calendar';

describe('local decorative calendar', () => {
  it.each([
    ['2026-02-15', 'studio'], ['2026-02-16', 'lunar'], ['2026-02-17', 'lunar'],
    ['2026-03-03', 'lunar'], ['2026-03-04', 'studio'],
    ['2027-02-04', 'studio'], ['2027-02-05', 'lunar'], ['2027-02-06', 'lunar'],
    ['2027-02-20', 'lunar'], ['2027-02-21', 'studio'],
    ['2028-01-24', 'studio'], ['2028-01-25', 'lunar'], ['2028-01-26', 'lunar'],
    ['2028-02-09', 'lunar'], ['2028-02-10', 'studio'],
    ['2026-12-14', 'studio'], ['2026-12-15', 'winter'], ['2027-01-02', 'winter'],
    ['2027-01-03', 'studio'],
  ])('uses the local civil day on %s', (value, scene) => {
    expect(calendarDay(value)).toBe(scene);
  });

  it('avoids UTC slicing near midnight and schedules the actual next local day', () => {
    const instant = new Date(2027, 0, 1, 0, 0, 0);
    expect(localDay(instant)).toBe('2027-01-01');
    const end = new Date(2028, 1, 29, 23, 59, 59, 900);
    expect(localDay(end)).toBe('2028-02-29');
    expect(nextDayDelay(end)).toBeGreaterThanOrEqual(100);
    expect(nextDayDelay(end)).toBeLessThan(200);
  });
});
