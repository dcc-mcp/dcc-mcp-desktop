import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cuemeshClient } from '../api/cuemeshClient';
import { sessionPictures } from '../lib/conversationMedia';
import type { Picture } from '../vendor/conversation/images';
import { ConversationGallery } from './ConversationGallery';
import { ImageDownload } from './chat/ChatAttachments';

interface Props {
  sessionId: string;
  ids: readonly string[];
  compare: (url: string, title: string) => void;
}

/** Mount per session and attachment set. Long histories load only near the viewport. */
export const SessionImageGallery = memo(function SessionImageGallery({ sessionId, ids, compare }: Props) {
  const { t } = useTranslation();
  const container = useRef<HTMLDivElement>(null);
  const [pictures, setPictures] = useState<Picture[]>();
  const [retry, setRetry] = useState(0);
  const key = ids.join(',');
  const loaded = useRef(new Map<string, Picture>());
  useEffect(() => {
    loaded.current.clear();
    setPictures(undefined);
  }, [sessionId, key]);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let started = false;
    const load = async () => {
      if (started || signal.aborted) return;
      started = true;
      const ids = key.split(',');
      const images = await Promise.allSettled(ids.filter(id => !loaded.current.has(id)).map(id =>
        cuemeshClient.getSessionImage(sessionId, id, signal)));
      if (signal.aborted) return;
      const ready = sessionPictures(images.flatMap(image => image.status === 'fulfilled' ? [image.value] : []));
      for (const picture of ready) if (picture.id) loaded.current.set(picture.id, picture);
      setPictures(ids.flatMap(id => loaded.current.get(id) ?? []));
    };
    if (!retry && typeof IntersectionObserver !== 'undefined' && container.current) {
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || signal.aborted) return;
        observer.disconnect();
        void load();
      }, { rootMargin: '240px' });
      observer.observe(container.current);
      // Fallback if nested scroll container delays intersection callbacks
      const fallbackTimer = window.setTimeout(() => {
        observer.disconnect();
        void load();
      }, 1200);
      return () => {
        window.clearTimeout(fallbackTimer);
        observer.disconnect();
        controller.abort();
      };
    }
    void load();
    return () => controller.abort();
  }, [sessionId, key, retry]);

  return <div ref={container} className="min-w-0">
    {pictures ? <>
      <ConversationGallery pictures={pictures} actions={({ src, alt }) => <>
        <ImageDownload src={src} name={alt} />
        <button type="button" className="shrink-0 whitespace-nowrap" onClick={() => compare(src, alt)}>{t('chat.compareImage')}</button>
      </>} />
      {pictures.length < ids.length && <>
        <span role="status" className="text-xs text-[var(--dcc-secondary)]">{t('chat.attachments.unavailable')}</span>
        <button type="button" className="shrink-0 whitespace-nowrap px-2 text-xs text-[var(--dcc-link)]"
          onClick={() => setRetry((n) => n + 1)}>{t('chat.retryImages')}</button>
      </>}
    </> : <span className="text-[12px] text-[var(--dcc-muted)]">{t('chat.loadingImages')}</span>}
  </div>;
});
