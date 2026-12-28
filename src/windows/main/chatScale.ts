/** Size the reading lane against the remaining work surface, not monitor pixels or device zoom. */
export function chatScale(width: number, height: number) {
  return Math.max(0, Math.min(1, (width - 920) / 1500, (height - 660) / 600));
}

/** ResizeObserver can fire for every step of a split. Keep those updates outside the React tree. */
export function observeChatSize(pane: HTMLElement, onNarrow: (narrow: boolean) => void) {
  let prior: boolean | undefined;
  let scale: string | undefined;
  let previousHeight = 0;
  return () => {
    const { clientWidth: width, clientHeight: height } = pane;
    if (!width) return;
    const narrow = width < 480;
    if (narrow !== prior) {
      prior = narrow;
      onNarrow(narrow);
    }
    if (!height) return;
    if (height !== previousHeight) {
      previousHeight = height;
      pane.style.setProperty('--chat-height', height + 'px');
    }
    const next = chatScale(width, height).toFixed(3);
    if (scale !== next) {
      scale = next;
      pane.style.setProperty('--chat-growth', next);
    }
  };
}
