// File extraction adapted from Desktop HybridComposer, Copyright (c) 2026 Long Hao, MIT.
/** Protocol ceiling. The selected runtime can advertise a smaller batch. */
export const maxTransferFiles = 12;

/** Inspect metadata only. WebViews may protect file contents until drop or paste. */
export function hasAttachmentFiles(data: DataTransfer | null | undefined): boolean {
  return !!data && (data.types?.includes('Files') || !!data.files?.length ||
    Array.from(data.items ?? []).some(item => item.kind === 'file'));
}

export type AttachmentBatch = { files: File[]; unavailable: number };
type EntryItem = DataTransferItem & {
  getAsFileSystemHandle?: () => Promise<FileSystemHandle | null>;
};
type Candidate = File | null | Promise<File | null>;

// Both APIs are scoped to the actual transfer. Never request a permission,
// interpret a pasted path, enumerate a directory or read the system clipboard.
function fileEntry(item: EntryItem): Candidate {
  try {
    const entry = item.webkitGetAsEntry?.();
    if (entry) {
      if (!entry.isFile || entry.isDirectory) return null;
      return bounded(new Promise<File | null>((resolve) => {
        (entry as FileSystemFileEntry).file(resolve, () => resolve(null));
      }));
    }
  } catch { /* Some WebViews implement only the handle API. */ }
  try {
    // Start acquiring the handle while the drop or paste event is still live.
    const handle = item.getAsFileSystemHandle?.();
    if (handle) return bounded(handle.then(value =>
      value?.kind === 'file' ? (value as FileSystemFileHandle).getFile() : null));
  } catch { /* Reject only this item. */ }
  return null;
}

function bounded(pending: Promise<File | null>): Promise<File | null> {
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(null), 5000);
    pending.then(file => {
      clearTimeout(timer);
      resolve(file instanceof File ? file : null);
    }, () => { clearTimeout(timer); resolve(null); });
  });
}

function candidates(data: DataTransfer | null | undefined, entries: boolean): Candidate[] {
  if (!data) return [];
  const direct = data.files;
  if (direct?.length) return Array.from(direct);
  return Array.from(data.items ?? []).filter(item => item.kind === 'file').map((item, index) => {
    // A large drag must not start an unbounded number of native file requests.
    if (entries && index >= maxTransferFiles) return null;
    try {
      const file = item.getAsFile();
      if (file) return file;
    } catch { /* Keep readable siblings and try an event-owned file entry. */ }
    return entries ? fileEntry(item) : null;
  });
}

/** Synchronous callers never start background work. */
export function attachmentFiles(data: DataTransfer | null | undefined): File[] {
  return candidates(data, false).filter((file): file is File => file !== null && !(file instanceof Promise));
}

/** Preserve native order. Usual file lists are delivered in the original event turn. */
export function attachmentBatch(data: DataTransfer): AttachmentBatch | Promise<AttachmentBatch> {
  const inputs = candidates(data, true);
  const declaredOnly = !inputs.length && !!data.types?.includes('Files');
  const batch = (items: (File | null)[]) => {
    const files = items.filter((file): file is File => file !== null);
    return { files, unavailable: items.length - files.length || Number(declaredOnly) };
  };
  return inputs.some(item => item instanceof Promise)
    ? Promise.all(inputs).then(batch) : batch(inputs as (File | null)[]);
}
