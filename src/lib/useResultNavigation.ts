import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';

export function isComposingKey(event: KeyboardEvent) {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

/** Keep focus in the editor while moving the active descendant through the visible results. */
export function useResultNavigation<T extends HTMLElement = HTMLButtonElement>(scope: string, count: number) {
  const listId = useId();
  const activeRef = useRef<T>(null);
  const [index, setIndex] = useState(0);
  const activeIndex = count === 0 ? -1 : index < count ? index : 0;
  const itemId = (i: number) => `${listId}-${i}`;

  useLayoutEffect(() => {
    setIndex(0);
  }, [scope, count]);

  useLayoutEffect(() => {
    activeRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeIndex, scope, count]);

  function handleKey(event: KeyboardEvent, choose: (index: number) => void) {
    if (event.defaultPrevented || isComposingKey(event) || event.ctrlKey || event.metaKey ||
        event.altKey || event.shiftKey || !count) return false;
    const { key } = event;
    if (key !== 'ArrowDown' && key !== 'ArrowUp' && key !== 'Enter') return false;
    event.preventDefault();
    if (key === 'Enter') {
      if (!event.repeat) choose(activeIndex);
    } else {
      const step = key === 'ArrowDown' ? 1 : -1;
      setIndex(current => (current + step + count) % count);
    }
    return true;
  }

  function rowProps(i: number) {
    return {
      id: itemId(i),
      'aria-selected': i === activeIndex,
      ref: i === activeIndex ? activeRef : undefined,
      // A stationary pointer must not steal selection when the list scrolls under it.
      onMouseMove: () => setIndex(i),
    };
  }

  return {
    listId, activeIndex, rowProps, handleKey,
    inputProps: {
      'aria-controls': count ? listId : undefined,
      'aria-activedescendant': activeIndex < 0 ? undefined : itemId(activeIndex),
    },
  };
}
