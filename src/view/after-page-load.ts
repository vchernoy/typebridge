/** Dynamic editor imports may finish after window.load. Use the same readiness
 * rule as the host entry: run immediately after a completed load, otherwise
 * register one listener. No double registration if load is dispatched again. */
export function afterPageLoad(run: () => void, page: Pick<Document, 'readyState'> = document, target: Pick<Window, 'addEventListener'> = window): void {
  if (page.readyState === 'complete') run();
  else target.addEventListener('load', run, { once: true });
}
