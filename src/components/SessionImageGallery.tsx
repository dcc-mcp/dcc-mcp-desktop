import { memo, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { cuemeshClient } from '../api/cuemeshClient';
import { sessionPictures } from '../lib/conversationMedia';
import type { Picture } from '../vendor/conversation/images';
import { ConversationGallery } from './ConversationGallery';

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
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      const images = await Promise.allSettled(key.split(',').map((id) =>
        cuemeshClient.getSessionImage(sessionId, id, signal)));
      if (!signal.aborted) {
        setPictures(sessionPictures(images.flatMap((image) => image.status === 'fulfilled' ? [image.value] : [])));
      }
    };
    if (!retry && typeof IntersectionObserver !== 'undefined' && container.current) {
      const observer = new IntersectionObserver((entries) => {
        if (!entries.some((entry) => entry.isIntersecting) || signal.aborted) return;
        observer.disconnect();
        void load();
      }, { rootMargin: '160px' });
      observer.observe(container.current);
      return () => { observer.disconnect(); controller.abort(); };
    }
    void load();
    return () => controller.abort();
  }, [sessionId, key, retry]);

  return <div ref={container} className="min-w-0">
    {pictures ? <>
      <ConversationGallery pictures={pictures} actions={({ src, alt }) =>
        <button type="button" onClick={() => compare(src, alt)}>{t('chat.compareImage')}</button>} />
      {pictures.length < ids.length && <button type="button" className="text-[12px] text-[var(--dcc-link)]"
        onClick={() => setRetry((n) => n + 1)}>{t('chat.retryImages')}</button>}
    </> : <span className="text-[12px] text-[var(--dcc-muted)]">{t('chat.loadingImages')}</span>}
  </div>;
});
