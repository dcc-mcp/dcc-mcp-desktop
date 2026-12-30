import { attachmentLimit } from './chatAttachments';
import { referenceImageDelivery } from '../windows/main/cuemesh/chatRequests';
import type { AgentRuntime } from '../windows/main/cuemesh/client';

function count(value: number | undefined, fallback: number) {
  if (value === undefined) return fallback;
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, attachmentLimit) : 0;
}

export function runtimeAttachmentCount(runtime?: AgentRuntime) {
  return count(runtime?.capabilities?.max_attachments, attachmentLimit);
}

export function runtimeAttachmentRoom(used: number, runtime?: AgentRuntime) {
  return Math.max(0, runtimeAttachmentCount(runtime) - Math.max(0, used));
}

/** Existing adapters without a batch advertisement retain their single image path. */
function referenceCount(runtime?: AgentRuntime) {
  if (referenceImageDelivery(runtime) === 'session') return 0;
  return Math.min(runtimeAttachmentCount(runtime), count(runtime?.capabilities?.max_reference_images, 1));
}

export function checkImageCount(size: number, runtime?: AgentRuntime) {
  if (!size) return;
  const quota = referenceCount(runtime);
  if (size > runtimeAttachmentCount(runtime) ||
      (runtime?.capabilities?.max_reference_images !== undefined && quota > 0 && size > quota)) {
    throw new Error(`当前运行时每轮最多接收 ${quota} 张参考图，请移除多余图片。`);
  }
}

/** Keep every attachment in the session. Publish model input only when explicitly supported. */
export function imageReferenceAttributes(ids: readonly string[], runtime?: AgentRuntime) {
  if (!ids.length) return {};
  checkImageCount(ids.length, runtime);
  if (new Set(ids).size !== ids.length || ids.some(id => !id?.trim())) {
    throw new Error('图片上传回执重复或缺失，请重新添加图片。');
  }
  const count = referenceCount(runtime);
  const attachments = {desktop_image_ids: [...ids]};
  if (!count) return attachments;
  return count > 1 && ids.length > 1
    ? {...attachments, reference_image_ids:[...ids]}
    : {...attachments, reference_image_id:ids[0]};
}
