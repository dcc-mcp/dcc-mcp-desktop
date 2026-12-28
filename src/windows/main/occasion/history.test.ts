import { describe, expect, it } from 'vitest';
import { history, type HistoryEntry } from './history';

// Keep the reviewed event dates separate from the lookup data. No clock or network is needed.
const checkedDates: Record<string, string> = {
  'arpanet-tcp-ip': '1983-01-01',
  'luna-one-launch': '1959-01-02',
  'change-four-landing': '2019-01-03',
  'burj-khalifa-opening': '2010-01-04',
  'golden-gate-construction': '1933-01-05',
  'speedwell-telegraph': '1838-01-06',
  'jupiter-lights': '1610-01-07',
  'eniac-unveiling': '1946-02-14',
  'phonograph-patent': '1878-02-19',
  'telephone-speech': '1876-03-10',
  'nausicaa-japan': '1984-03-11',
  'national-gallery-dedication': '1941-03-17',
  'vostok-one': '1961-04-12',
  'paris-impressionists': '1874-04-15',
  'web-public-domain': '1993-04-30',
  'carnegie-opening-concert': '1891-05-05',
  'academy-awards-banquet': '1929-05-16',
  'washington-baltimore-telegraph': '1844-05-24',
  'hayabusa-capsule': '2010-06-13',
  'manchester-baby': '1948-06-21',
  'walkman-debut': '1979-07-01',
  'night-watch-research': '2019-07-08',
  'apollo-eleven-landing': '1969-07-20',
  'flowers-and-trees': '1932-07-30',
  'castle-in-the-sky': '1986-08-02',
  'louvre-public-opening': '1793-08-10',
  'daguerreotype-process': '1839-08-19',
  'ipod-nano-introduction': '2005-09-07',
  'ibm-ramac-system': '1956-09-13',
  'cannes-magic-lantern': '1946-09-20',
  'jazz-singer-premiere': '1927-10-06',
  'palace-museum-opening': '1925-10-10',
  'sydney-opera-house': '1973-10-20',
  'optical-theatre': '1892-10-28',
  'old-mill-camera': '1937-11-05',
  'moma-first-show': '1929-11-07',
  'steamboat-willie-sound': '1928-11-18',
  'toy-story-release': '1995-11-22',
  'snow-white-premiere': '1937-12-21',
  'apollo-eight-earthrise': '1968-12-24',
  'webb-launch': '2021-12-25',
  'kelly-gang-melbourne': '1906-12-26',
  'apollo-eight-splashdown': '1968-12-27',
  'lumiere-paris-screening': '1895-12-28',
  'caltech-miniaturization': '1959-12-29',
  'asakusa-ueno-subway': '1927-12-30',
  'times-square-ball': '1907-12-31',
};

const publishers: Record<string, string> = {
  'archive.computerhistory.org': 'Computer History Museum',
  'bk.emaar.com': 'Emaar',
  'blog.scienceandmediamuseum.org.uk': 'National Science and Media Museum',
  'd23.com': 'D23',
  'home.cern': 'CERN',
  'library.caltech.edu': 'Caltech Library',
  'npgallery.nps.gov': 'National Park Service',
  'nssdc.gsfc.nasa.gov': 'NASA',
  'onetimessquare.com': 'One Times Square',
  'science.nasa.gov': 'NASA',
  'thewaltdisneycompany.com': 'The Walt Disney Company',
  'www.apple.com': 'Apple',
  'www.carnegiehall.org': 'Carnegie Hall',
  'www.cinematheque.fr': 'La Cinémathèque française',
  'www.cnsa.gov.cn': 'China National Space Administration',
  'www.computerhistory.org': 'Computer History Museum',
  'www.dpm.org.cn': 'The Palace Museum',
  'www.esa.int': 'European Space Agency',
  'www.festival-cannes.com': 'Festival de Cannes',
  'www.ghibli.jp': 'Studio Ghibli',
  'www.goldengate.org': 'Golden Gate Bridge District',
  'www.internetsociety.org': 'Internet Society',
  'www.jaxa.jp': 'JAXA',
  'www.loc.gov': 'Library of Congress',
  'www.louvre.fr': 'Musée du Louvre',
  'www.manchester.ac.uk': 'University of Manchester',
  'www.metmuseum.org': 'The Metropolitan Museum of Art',
  'www.moma.org': 'The Museum of Modern Art',
  'www.musee-orsay.fr': 'Musée d’Orsay',
  'www.nasa.gov': 'NASA',
  'www.nga.gov': 'National Gallery of Art',
  'www.nma.gov.au': 'National Museum of Australia',
  'www.oscars.org': 'Academy of Motion Picture Arts and Sciences',
  'www.rijksmuseum.nl': 'Rijksmuseum',
  'www.sony.com': 'Sony',
  'www.sydneyoperahouse.com': 'Sydney Opera House',
  'www.tokyometro.jp': 'Tokyo Metro',
  'www.waltdisney.org': 'The Walt Disney Family Museum',
};

const limits = { 'zh-CN': 24, 'en-US': 65, 'ja-JP': 35 } as const;
const locales = Object.keys(limits) as Array<keyof HistoryEntry['title']>;

describe('offline occasion history', () => {
  it('covers all months and illustration themes with one immutable entry per day', () => {
    const calendar: readonly HistoryEntry[] = history;
    const days = calendar.map(item => item.day);
    expect(Object.isFrozen(calendar)).toBe(true);
    expect(days.length).toBeGreaterThanOrEqual(30);
    expect(days).toEqual([...new Set(days)].sort());
    expect(new Set(days.map(day => day.slice(0, 2))).size).toBe(12);
    expect([...new Set(calendar.map(item => item.scene))].sort()).toEqual([
      'cinema', 'computing', 'design', 'sky', 'sound',
    ]);
    expect(calendar.map(item => item.id).sort()).toEqual(Object.keys(checkedDates).sort());
  });

  it.each(history)('$id has its original date, three compact titles and a direct citation', item => {
    expect(Object.isFrozen(item)).toBe(true);
    expect(Object.isFrozen(item.title)).toBe(true);
    expect(item.id).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    expect(item.day).toMatch(/^\d{2}-\d{2}$/);
    expect(Number.isInteger(item.year)).toBe(true);
    const date = `${item.year}-${item.day}`;
    expect(date).toBe(checkedDates[item.id]);
    expect(new Date(date + 'T00:00:00Z').toISOString().slice(0, 10)).toBe(date);
    expect(Object.keys(item.title).sort()).toEqual([...locales].sort());
    expect(new Set(Object.values(item.title)).size).toBe(3);
    for (const locale of locales) {
      const title = item.title[locale];
      expect(title).toBe(title.trim());
      expect(title).not.toMatch(/^\d{4}|[\r\n<>]|https?:\/\//i);
      expect([...title].length).toBeGreaterThan(0);
      expect([...title].length).toBeLessThanOrEqual(limits[locale]);
    }
    expect(item.title['zh-CN']).toMatch(/\p{Script=Han}/u);
    expect(item.title['en-US']).toMatch(/[a-z]/i);
    expect(item.title['ja-JP']).toMatch(/[ぁ-んァ-ヶ]/u);

    const url = new URL(item.source);
    expect(item.source).toBe(`https://${url.hostname}${url.pathname}`);
    expect(url.pathname).not.toBe('/');
    expect(publishers[url.hostname]).toBeTruthy();
    expect(item.sourceName).toBe(publishers[url.hostname]);
  });

  it('covers both sides of New Year without an invented worldwide priority claim', () => {
    const byDay = new Map(history.map(item => [item.day, item]));
    for (let date = 24; date <= 31; date++) expect(byDay.has(`12-${date}`)).toBe(true);
    for (let date = 1; date <= 7; date++) expect(byDay.has(`01-0${date}`)).toBe(true);
    expect(byDay.get('12-27')?.id).toBe('apollo-eight-splashdown');
    const screening = byDay.get('12-28');
    expect(screening).toMatchObject({ year: 1895, scene: 'cinema' });
    expect(screening?.title['zh-CN']).toMatch(/巴黎.*一法郎/);
    expect(screening?.title['en-US']).toMatch(/one-franc.*Paris/);
    expect(screening?.title['ja-JP']).toMatch(/パリ.*1フラン/);
    expect(Object.values(screening!.title).join(' ')).not.toMatch(/first|首|最早|初/i);
  });
});
