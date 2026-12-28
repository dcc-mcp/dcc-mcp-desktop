// Publish inputs are prepared once in a clean checkout (no network, build or signing).
// Their digest travels as a separate Actions job output, not inside a bundle/manifest.
import { execFileSync } from 'node:child_process';
import { lstat, realpath, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { releaseVersion, resolveReleaseNotes } from './release-notes.mjs';

const schemaVersion = 1;
const locales = ['en-US', 'zh-CN', 'ja-JP'];
const noteLimit = 16 * 1024;
const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = (value) => typeof value === 'string' && Buffer.byteLength(value) <= noteLimit;

async function sourceIdentity(channel, tag) {
  if (channel === 'dry-run') channel = 'stable'; // dry-run is a publish policy, not an update channel.
  const { version } = await readJson('package.json');
  if (releaseVersion(version) !== version) throw new Error('package.json needs a canonical semantic version');
  const commit = git('rev-parse', '--verify', 'HEAD^{commit}');
  const correctTag = channel === 'nightly' ? tag === 'nightly'
    : channel === 'preview' ? tag === 'preview-' + commit : releaseVersion(tag) === version;
  if (!['stable', 'beta', 'nightly', 'preview'].includes(channel) || !correctTag) {
    throw new Error(`Release channel/tag ${channel}/${tag} does not match package ${version}`);
  }
  return { channel, tag, version, commit };
}

// Shared legacy fields, never inferred from the manifest under test.
function notesFields(object) {
  return Object.hasOwn(object, 'notes_i18n')
    ? { notes: object.notes, notes_i18n: object.notes_i18n }
    : { notes: object.notes };
}

export async function readPreparedNotes(file, channel, tag) {
  const expected = await sourceIdentity(channel, tag);
  const prepared = await readJson(file);
  if (prepared?.schemaVersion !== schemaVersion || !isDeepStrictEqual(prepared.source, expected)) {
    throw new Error('Prepared release notes schema or source identity differs from the expected channel, tag, package version or checkout commit');
  }
  if (!validText(prepared.notes)) throw new Error('Malformed prepared default notes');
  if (Object.hasOwn(prepared, 'notes_i18n')) {
    const map = prepared.notes_i18n;
    const entries = isRecord(map) ? Object.entries(map) : [];
    if (!entries.length || entries.some(([locale, text]) => !locales.includes(locale) || !validText(text) || !text.trim())) {
      throw new Error('Malformed prepared release translations');
    }
    if (Object.hasOwn(map, 'en-US') && prepared.notes !== map['en-US']) {
      throw new Error('Prepared release notes have an invalid default fallback');
    }
  }
  return notesFields(prepared);
}

async function prepare(channel, tag, output) {
  const source = await sourceIdentity(channel, tag);
  // Do not label local edits (including untracked/ignored translations) as the release commit.
  const dirty = git('status', '--porcelain', '--untracked-files=all', '--ignored', '--',
    'package.json', 'CHANGELOG.md', `release-notes/${source.version}`);
  if (dirty) throw new Error(`Uncommitted release inputs; use the author preview or commit the inputs first:\n${dirty}`);
  // Reject even a new output inside the source tree (including a symlinked parent).
  const root = await realpath('.');
  const destination = path.join(await realpath(path.dirname(output)), path.basename(output));
  const relative = path.relative(root, destination).replaceAll(path.sep, '/').toLowerCase();
  if (relative === 'package.json' || relative === 'changelog.md' || /^(?:release-notes|\.git)(?:\/|$)/.test(relative)) {
    throw new Error('Choose a new JSON output outside the release source paths');
  }
  const fields = await resolveReleaseNotes(source.version);
  // Do not overwrite any other existing file or prepared snapshot, either.
  await writeFile(destination, `${JSON.stringify({ schemaVersion, source, ...fields }, null, 2)}\n`, { flag: 'wx' });
}

async function verify(channel, tag, input, manifestPath, repo) {
  const expected = await readPreparedNotes(input, channel, tag);
  const prepared = await readJson(input);
  const manifest = await readJson(manifestPath);
  const { version } = await readJson('package.json');
  if (manifest?.version !== version || !isDeepStrictEqual(notesFields(manifest), expected)) {
    throw new Error('Updater manifest version, default notes, or exact localized notes differ from the prepared release');
  }
  if (channel === 'beta') {
    if (manifest.channel !== 'beta' || manifest.tag !== tag || manifest.commit !== prepared.source?.commit) {
      throw new Error('Beta updater manifest channel, tag, or commit differs from the prepared release');
    }
  }
  // The same SemVer and text can legitimately appear on both channels. Asset URLs
  // must still target this release, not signed assets from another tag/channel.
  const entries = Object.values(manifest.platforms ?? {});
  if (!entries.length || entries.some(({ url }) => {
    const target = new URL(url);
    const parts = target.pathname.split('/'); // /owner/repo/releases/download/tag/asset
    const wrongRepo = repo !== undefined && parts.slice(1, 3).join('/') !== repo;
    return target.origin !== 'https://github.com' || wrongRepo || parts.length !== 7 ||
      parts.slice(3, 6).join('/') !== `releases/download/${tag}` || !parts[6];
  })) throw new Error(`Updater manifest asset URLs do not target ${tag}${repo ? ` of ${repo}` : ''}`);
  console.log(`Verified ${manifestPath}: package ${version}, default text and ${Object.keys(expected.notes_i18n ?? {}).length} authored languages.`);
}

// Check all authored versions on PRs, including future ones before package.json is bumped.
async function validateAuthoring() {
  const dir = 'release-notes';
  if (!(await lstat(dir)).isDirectory()) throw new Error('Expected release-notes directory');
  let count = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.md')) continue;
    if (!entry.isDirectory() || releaseVersion(entry.name) !== entry.name) {
      throw new Error(`Expected a canonical release version directory: ${entry.name}`);
    }
    await resolveReleaseNotes(entry.name);
    count++;
  }
  console.log(`Validated ${count} authored version directories.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [cmd, ...args] = process.argv.slice(2);
  if (cmd === 'prepare' && args.length === 3) await prepare(...args);
  else if (cmd === 'verify' && (args.length === 4 || args.length === 5)) await verify(...args);
  else if (cmd === 'validate' && !args.length) await validateAuthoring();
  else throw new Error('Usage: prepared-release-notes.mjs validate | prepare <stable|beta|nightly|preview|dry-run> <tag> <prepared.json> | verify <channel> <tag> <prepared.json> <manifest.json> [owner/repo]');
}
