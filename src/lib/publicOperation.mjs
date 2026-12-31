import commandVerbs from '../../config/command-captions.json' with { type: 'json' };

/** Only fixed program names and verbs can cross the activity boundary. */
const verbs = commandVerbs;

export function publicCommandLabel(value) {
  if (typeof value !== 'string') return;
  const tokens = value.slice(0, 512).trim().split(/\s+/, 6);
  const prefix = tokens[0]?.toLowerCase() === 'vx' ? 'vx ' : '';
  if (prefix) tokens.shift();
  const program = tokens.shift()?.replace(/\.exe$/i, '').toLowerCase();
  if (!program || !Object.hasOwn(verbs, program)) return;
  let label = prefix + program;
  const verb = tokens[0];
  if (verb && verbs[program].split(' ').includes(verb)) label += ' ' + tokens.shift();
  if (label === prefix + 'git status') {
    while (tokens.length && ['--short', '--branch', '-sb', '--porcelain'].includes(tokens[0])) {
      label += ' ' + tokens.shift();
    }
  }
  return tokens.length || value.length > 512 ? label + ' …' : label;
}

/** Keep only a bounded identifier. Some providers put an entire command in tool_name. */
export function publicToolName(value) {
  if (typeof value !== 'string') return;
  const id = value.trim();
  if (/^(?:sk[-_]|gh[pousr]_|github_pat_|xox[baprs]-|eyJ[A-Za-z0-9_-]{12,})/i.test(id)) return;
  return /^[\p{L}_][\p{L}\p{N}_.-]{0,95}$/u.test(id) && !id.includes('..') ? id : undefined;
}
