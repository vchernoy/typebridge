/** Lazy Share preparation boundary; callers must supply the captured source explicitly. */
import { renderActive } from '@vchernoy/remark-active';
import { inspectInputs } from '@vchernoy/active-runtime';
import { captureInputs, inspectInputSnapshot, type InputSnapshot } from '../editor/input-snapshot';

/** Apply supported model/control validation without mounting a visible document, loading KaTeX, or touching storage. */
export function compatibleInputSnapshot(source: string, locale: string, candidate: unknown): InputSnapshot | undefined {
  const checked = inspectInputSnapshot(candidate);
  if (!checked.ok) return;
  const rendered = renderActive(source, { locale });
  if (rendered.messages.some(message => message.severity === 'error')) return;
  const root = document.createElement('div');
  // Only sanitized package output crosses this boundary; the root is never attached.
  root.innerHTML = rendered.html;
  const inspected = inspectInputs(root, { locale, initialInputs: new Map(checked.snapshot.values) });
  const accepted = captureInputs(inspected.values);
  return accepted.ok ? accepted.snapshot : undefined;
}
