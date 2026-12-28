import { useLayoutEffect, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelResizeHandle } from '../PanelResizeHandle';
import { usePanelHeight } from '../panelHeight';

interface Props {
  field: RefObject<HTMLTextAreaElement | null>;
  text: string;
  adjustable: boolean;
  compact: boolean;
}

export function ComposerHeight({ field, text, adjustable, compact }: Props) {
  const { t } = useTranslation();
  const [room, setRoom] = useState(720);
  const [natural, setNatural] = useState(26);
  const size = usePanelHeight('composerHeightPx', room, natural);
  const height = adjustable ? size.value : Math.min(natural, compact ? 96 : size.max, 180);

  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    const parent = input.closest?.<HTMLElement>('.dcc-chat-pane');
    let width = -1;
    function measure() {
      if (!input) return;
      const available = parent?.clientHeight || window.innerHeight;
      if (available) setRoom(available);
      if (input.clientWidth === width) return;
      width = input.clientWidth;
      const previous = input.style.height;
      const scroll = input.scrollTop;
      input.style.height = 'auto';
      setNatural(Math.max(26, input.scrollHeight || 0));
      input.style.height = previous;
      input.scrollTop = scroll;
    }
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    if (parent) observer?.observe(parent);
    observer?.observe(input);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [field, text]);

  useLayoutEffect(() => {
    const input = field.current;
    if (!input) return;
    input.style.height = height + 'px';
    input.style.overflowY = natural > height ? 'auto' : 'hidden';
  }, [field, natural, height]);

  if (!adjustable || size.min === size.max) return null;
  return <div className="dcc-composer-resize absolute inset-x-0 top-0 flex justify-center">
    <PanelResizeHandle className="w-14" axis="y" direction={-1}
      label={t('panelSize.composer')} {...size.handle} />
  </div>;
}
