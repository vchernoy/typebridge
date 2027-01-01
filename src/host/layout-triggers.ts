/**
 * What makes the host lay out its windows again (#175 step 6): its box changing size, a new
 * layout mode chosen in Settings here or in another tab, and the device's pointer or viewport
 * class changing.
 */
import { HOST_LAYOUT_MODE_KEY, STACK_VIEWPORT_MAX_PX, type LayoutModePreference } from './layout-mode';

export type LayoutTriggerHandlers = {
  root: HTMLElement;
  onResize: () => void;
  /** The mode may have changed; `preference` is the one just chosen, if known. */
  onModeChange: (preference?: LayoutModePreference) => void;
};

/** Start watching. Returns a function that stops it. */
export function watchLayoutTriggers({ root, onResize, onModeChange }: LayoutTriggerHandlers): () => void {
  const onLayoutModeEvent = (event: Event): void => {
    const detail = (event as CustomEvent<{ preference?: LayoutModePreference }>).detail;
    onModeChange(detail?.preference);
  };
  const onStorage = (event: StorageEvent): void => {
    if (event.key !== null && event.key !== HOST_LAYOUT_MODE_KEY) return;
    onModeChange();
  };
  const onCapabilityChange = (): void => { onModeChange(); };
  const mediaQueries = typeof matchMedia === 'function'
    ? [
      matchMedia(`(max-width: ${STACK_VIEWPORT_MAX_PX}px)`),
      matchMedia('(any-pointer: fine)'),
      matchMedia('(hover: hover)'),
    ]
    : [];

  window.addEventListener('resize', onResize);
  window.addEventListener('typebridge-layout-mode', onLayoutModeEvent as EventListener);
  window.addEventListener('storage', onStorage);
  for (const mq of mediaQueries) mq.addEventListener('change', onCapabilityChange);
  // Update notice / toolbar reflow change host-root without a window resize.
  const rootObserver = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => { onResize(); })
    : undefined;
  rootObserver?.observe(root);

  return () => {
    window.removeEventListener('resize', onResize);
    window.removeEventListener('typebridge-layout-mode', onLayoutModeEvent as EventListener);
    window.removeEventListener('storage', onStorage);
    for (const mq of mediaQueries) mq.removeEventListener('change', onCapabilityChange);
    rootObserver?.disconnect();
  };
}
