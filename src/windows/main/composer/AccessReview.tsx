import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Folder, Globe2, SquareTerminal, TriangleAlert } from 'lucide-react';
import { useOverlayOcclusion } from '../../../lib/useOverlayOcclusion';
import {
  confirmFullAccess, fullAccessConfirmed, type SessionPolicy, type SessionPolicyScope,
} from '../../../stores/sessionPolicy';

export interface AccessReviewRequest {
  scope: SessionPolicyScope;
  policy: SessionPolicy;
  current: () => boolean;
}

const risks = [
  ['files', Folder], ['commands', SquareTerminal], ['network', Globe2],
] as const;

/** An ordinary menu selection, focus change, dismissal or navigation can never confirm access. */
export function AccessReview({ request, close }: {
  request: AccessReviewRequest;
  close: (outcome: 'cancelled' | 'confirmed' | 'unavailable') => void;
}) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const alive = useRef(false);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  useOverlayOcclusion(true);

  useLayoutEffect(() => {
    const el = dialog.current;
    if (!el?.showModal) return;
    alive.current = true;
    el.showModal();
    cancel.current?.focus({ preventScroll: true });
    return () => {
      alive.current = false;
      el.close();
    };
  }, [request]);

  async function confirm() {
    if (sending.current) return;
    const current = () => alive.current && !!dialog.current?.open &&
      document.visibilityState === 'visible' && document.hasFocus() && request.current();
    if (!current()) {
      close('unavailable');
      return;
    }
    sending.current = true;
    setBusy(true);
    try {
      const result = await confirmFullAccess(request.scope, request.policy, current);
      if (!alive.current) return;
      if (result.error === 'cancelled') {
        close('cancelled');
        return;
      }
      close(result.status === 'ready' && !result.error && current() &&
        fullAccessConfirmed(request.scope, result.policy) ? 'confirmed' : 'unavailable');
    } catch {
      if (alive.current) close('unavailable');
    }
  }

  return <dialog ref={dialog} aria-labelledby="dcc-review-title" aria-describedby="dcc-review-intro dcc-review-warning"
    className="dcc-access-review dcc-scroll-thin" aria-busy={busy}
    onCancel={event => {
      event.preventDefault();
      if (!sending.current) close('cancelled');
    }}
    onKeyDown={event => {
      if (event.key === 'Escape') event.stopPropagation();
    }}
    onClick={event => {
      if (event.target !== event.currentTarget || sending.current) return;
      const rect = event.currentTarget.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right ||
          event.clientY < rect.top || event.clientY > rect.bottom) close('cancelled');
    }}>
    <h2 id="dcc-review-title"><TriangleAlert size={21} />{t('accessReview.heading')}</h2>
    <p id="dcc-review-intro">{t('accessReview.intro')}</p>
    <ul>
      {risks.map(([name, Icon]) => <li key={name}>
        <Icon size={21} aria-hidden="true" />
        <div className="min-w-0">
          <strong>{t('accessReview.' + name)}</strong>
          <p>{t('accessReview.' + name + 'Hint')}</p>
        </div>
      </li>)}
    </ul>
    <p id="dcc-review-warning">{t('accessReview.warning')}</p>
    <footer>
      <button ref={cancel} type="button" disabled={busy} onClick={() => close('cancelled')}>
        {t('accessReview.cancel')}
      </button>
      <button data-confirm-access type="button" disabled={busy} onClick={() => void confirm()}>
        <TriangleAlert size={15} aria-hidden="true" />{t('accessReview.confirm')}
      </button>
    </footer>
  </dialog>;
}
