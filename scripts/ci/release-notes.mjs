// Offline authoring tools; the release workflow uses these with no npm install.
import { copyFile, lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const locales = ['en-US', 'zh-CN', 'ja-JP'];
const notesLimit = 16 * 1024; // UTF-8 bytes per language, shared with the native updater.
const blockStart = '<!-- dcc-buddy:release-highlights -->';
const blockEnd = '<!-- /dcc-buddy:release-highlights -->';

// Major/minor/patch cannot have leading zeroes; prerelease and build segments
// are ASCII alphanumerics or hyphens. Numeric prerelease segments are checked below.
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/;

export function releaseVersion(tag) {
  const version = typeof tag === 'string' ? tag.replace(/^v/, '') : '';
  const match = version.length <= 128 && semver.exec(version);
  if (!match || match[4]?.split('.').some((part) => /^0\d+$/.test(part))) {
    throw new Error(`Expected a semantic version (e.g. v1.2.3), got ${JSON.stringify(tag)}`);
  }
  return version;
}

async function directoryExists(dir) {
  try {
    if (!(await lstat(dir)).isDirectory()) throw new Error(`Expected a directory, not a symlink or file: ${dir}`);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

// Match the whole heading token, including any prerelease/build identifiers.
// A different H2 (including Unreleased) always ends the selected section.
export function changelogSection(changelog, version, byteLimit = notesLimit) {
  const lines = [];
  let active = false;
  for (const line of changelog.split(/\r?\n/)) {
    const heading = /^##[ \t]+(.+)$/.exec(line);
    if (heading) {
      if (active) break;
      const token = /^(?:\[([^\]]+)\](?=\(|\s|$)|(\S+))/.exec(heading[1]);
      const label = token?.[1] ?? token?.[2];
      active = label === version || label === `v${version}`;
    } else if (active) lines.push(line);
  }
  const text = lines.join('\n').trim();
  if (Buffer.byteLength(text) <= byteLimit) return text;
  // Older technical changelogs may be long. Clip the excerpt, never an authored note.
  return Buffer.from(text).subarray(0, byteLimit - 3).toString('utf8').replace(/\uFFFD$/, '').trimEnd() + '…';
}

export async function resolveReleaseNotes(tag, { root = process.cwd(), changelog = path.join(root, 'CHANGELOG.md') } = {}) {
  const version = releaseVersion(tag);
  const parent = path.join(root, 'release-notes');
  const dir = path.join(parent, version);
  const authored = {};
  if (await directoryExists(parent) && await directoryExists(dir)) {
    const entries = await readdir(dir, { withFileTypes: true });
    if (!entries.length) throw new Error(`Empty release notes directory: ${dir}`);
    for (const entry of entries) {
      if (!entry.isFile() || !locales.some((locale) => entry.name === `${locale}.md`)) {
        throw new Error(`Unsupported release note: ${path.join(dir, entry.name)} (expected ${locales.join(', ')} .md files)`);
      }
    }
    for (const locale of locales) {
      if (!entries.some(({ name }) => name === `${locale}.md`)) continue;
      const file = path.join(dir, `${locale}.md`);
      if ((await lstat(file)).size > notesLimit) throw new Error(`Release note exceeds ${notesLimit} bytes: ${file}`);
      let decoded;
      try {
        decoded = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
      } catch (cause) {
        if (cause.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw cause;
        throw new Error(`Invalid UTF-8 in release note: ${file}`, { cause });
      }
      const text = decoded.replace(/\r\n/g, '\n').trim();
      const hasContent = Boolean(text.replace(/<!--[\s\S]*?-->/g, '').trim());
      const reservedMarker = ['<!-- TEMPLATE:', blockStart, blockEnd].some((marker) => text.includes(marker));
      if (!hasContent || reservedMarker || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(text)) {
        throw new Error(`Empty, unfinished or invalid release note: ${file}`);
      }
      authored[locale] = text;
    }
  }
  let notes = authored['en-US'];
  if (!notes) {
    try {
      notes = changelogSection(await readFile(changelog, 'utf8'), version);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      notes = '';
    }
  }
  return Object.keys(authored).length ? { notes, notes_i18n: authored } : { notes };
}

// Only our marked block is replaceable; release-please's changelog and any manual
// notes outside it are preserved. Don't duplicate changelog fallbacks as highlights.
export function githubReleaseBody({ notes_i18n: authored = {} }, body) {
  let technical = body;
  const start = body.indexOf(blockStart);
  const end = body.indexOf(blockEnd);
  if (start !== -1 || end !== -1) {
    if (start === -1 || end < start || start !== body.lastIndexOf(blockStart) || end !== body.lastIndexOf(blockEnd)) {
      throw new Error('Ambiguous release highlights markers; refusing to replace the existing release body.');
    }
    technical = (body.slice(0, start) + body.slice(end + blockEnd.length)).trim();
  }
  const summaries = [];
  if (authored['en-US']) summaries.push(authored['en-US']);
  for (const [locale, name] of [['zh-CN', '简体中文'], ['ja-JP', '日本語']]) {
    if (authored[locale]) summaries.push(`<details>\n<summary>${name}</summary>\n\n${authored[locale]}\n\n</details>`);
  }
  if (!summaries.length) return technical;
  return [`${blockStart}\n## Release highlights\n\n${summaries.join('\n\n')}\n${blockEnd}`, technical.trim()].filter(Boolean).join('\n\n');
}

async function scaffold(tag, selected) {
  const parent = path.resolve('release-notes');
  if (!await directoryExists(parent)) throw new Error('Run from the repository root.');
  const dir = path.join(parent, releaseVersion(tag));
  if (!selected.length) selected = ['en-US'];
  if (selected.some((locale) => !locales.includes(locale))) throw new Error(`Supported languages: ${locales.join(', ')}`);
  if (!await directoryExists(dir)) await mkdir(dir);
  for (const locale of new Set(selected)) {
    const file = path.join(dir, `${locale}.md`);
    await copyFile(path.join(parent, 'TEMPLATE.md'), file, constants.COPYFILE_EXCL);
    console.log(`Edit ${file}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [command, value, ...rest] = process.argv.slice(2);
  if (command === 'scaffold' && value) {
    await scaffold(value, rest);
  } else if (command === 'preview' && value && !rest.length) {
    console.log(JSON.stringify(await resolveReleaseNotes(value), null, 2));
  } else if (command === 'github-body' && value && rest.length === 1) {
    const manifest = JSON.parse(await readFile(value, 'utf8'));
    const body = githubReleaseBody(manifest, await readFile(rest[0], 'utf8'));
    if (body.length > 125000) throw new Error('Composed GitHub Release body exceeds 125000 characters; shorten it before publishing.');
    process.stdout.write(body);
  } else {
    throw new Error('Usage: release-notes.mjs scaffold <version> [en-US zh-CN ja-JP] | preview <version> | github-body <manifest.json> <existing-body.md>');
  }
}
