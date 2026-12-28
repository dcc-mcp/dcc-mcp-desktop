import type { WorkbenchState } from './useWorkbenchStore';

const submissions = new WeakSet<object>();

/** A direct UI intent is single-use. Native code verifies host ownership independently. */
export async function submitDirectText(send: WorkbenchState['sendPrompt']) {
  const marker = {};
  submissions.add(marker);
  try {
    return await send(undefined, undefined, marker);
  } finally {
    submissions.delete(marker);
  }
}

export function consumeDirectText(marker?: object) {
  return !!marker && submissions.delete(marker);
}
