/** Write during the initiating action. Never change the selection or retry a denied write. */
export async function copyTextToClipboard(text: string): Promise<void> {
  if (!text) throw new Error('No text to copy');
  const clipboard = globalThis.navigator?.clipboard;
  if (typeof clipboard?.writeText !== 'function') throw new Error('Clipboard API unavailable');
  const write = clipboard.writeText(text);
  if (typeof write?.then !== 'function') throw new Error('Clipboard write was not confirmed');
  await write;
}
