/**
 * Runtime failure tripwire for CDP-driven browser E2E checks.
 *
 * Captures uncaught exceptions and console errors delivered after Runtime.enable.
 * Warnings only fail when an explicit fatal-warning pattern matches; ordinary
 * browser warnings stay visible in the console without making every test noisy.
 */

function normalizePatterns(patterns) {
  return (patterns ?? []).map((pattern) =>
    pattern instanceof RegExp ? pattern : new RegExp(String(pattern), 'i'),
  );
}

function matchesAny(text, patterns) {
  return patterns.some((pattern) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

function remoteObjectText(value) {
  if (value == null) return '';
  if (Object.prototype.hasOwnProperty.call(value, 'value')) {
    return value.value == null ? String(value.value) : String(value.value);
  }
  return value.description ?? value.unserializableValue ?? '';
}

/** Turn one Runtime.exceptionThrown payload into a readable failure. */
export function exceptionTextFromCdp(params) {
  const details = params?.exceptionDetails;
  const description = details?.exception?.description;
  if (typeof description === 'string' && description.length > 0) return description;
  if (typeof details?.text === 'string' && details.text.length > 0) return details.text;
  return 'Uncaught page exception';
}

/** Extract readable text from one Runtime.consoleAPICalled payload. */
export function consoleTextFromCdp(params) {
  const args = Array.isArray(params?.args) ? params.args : [];
  return args.map(remoteObjectText).filter(Boolean).join(' ');
}

/**
 * @param {object} [options]
 * @param {(RegExp|string)[]} [options.ignoreConsoleErrors]
 *   Exact boundary noise the fixture deliberately produces. Do not use broad
 *   patterns that would also hide application failures.
 * @param {(RegExp|string)[]} [options.fatalWarningPatterns]
 *   Console warnings that should fail the scenario even though their CDP type
 *   is not "error".
 */
export function createRuntimeTripwire(options = {}) {
  const ignoredConsoleErrors = normalizePatterns(options.ignoreConsoleErrors);
  const fatalWarningPatterns = normalizePatterns(options.fatalWarningPatterns);
  const pageErrors = [];
  const consoleErrors = [];
  const consoleWarnings = [];

  const observe = (message) => {
    if (message?.method === 'Runtime.exceptionThrown') {
      const details = message.params?.exceptionDetails;
      const text = exceptionTextFromCdp(message.params);
      const origin = typeof details?.url === 'string' ? details.url : '';
      const description = typeof details?.exception?.description === 'string'
        ? details.exception.description
        : '';
      const exceptionText = typeof details?.text === 'string' ? details.text : '';
      if (!/chrome-extension:\/\/|extension:\/\//i.test(
        `${origin} ${description} ${exceptionText} ${text}`,
      )) pageErrors.push(text);
      return;
    }
    if (message?.method !== 'Runtime.consoleAPICalled') return;
    const text = consoleTextFromCdp(message.params);
    if (!text) return;
    const type = message.params?.type;
    if (type === 'error') {
      if (!matchesAny(text, ignoredConsoleErrors)) consoleErrors.push(text);
      return;
    }
    if ((type === 'warning' || type === 'warn') && matchesAny(text, fatalWarningPatterns)) {
      consoleWarnings.push(text);
    }
  };

  const mark = () => ({
    pageErrors: pageErrors.length,
    consoleErrors: consoleErrors.length,
    consoleWarnings: consoleWarnings.length,
  });

  const issuesSince = (from = {}) => ({
    pageErrors: pageErrors.slice(from.pageErrors ?? 0),
    consoleErrors: consoleErrors.slice(from.consoleErrors ?? 0),
    consoleWarnings: consoleWarnings.slice(from.consoleWarnings ?? 0),
  });

  /**
   * Throw when any captured runtime issue is newer than `from`.
   * The message includes each complete entry so CI failures are actionable.
   */
  const assertClean = (from, label = 'web page') => {
    const issues = issuesSince(from);
    const total =
      issues.pageErrors.length + issues.consoleErrors.length + issues.consoleWarnings.length;
    if (total === 0) return;
    throw new Error(
      `${label}: runtime tripwire found ${total} unexpected issue(s): ` +
        JSON.stringify(issues),
    );
  };

  return { pageErrors, consoleErrors, consoleWarnings, observe, mark, issuesSince, assertClean };
}
