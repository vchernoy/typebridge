import { describe, expect, it, vi } from 'vitest';
import { afterPageLoad } from './after-page-load';

describe('standalone editor offline startup after dynamic main import', () => {
  it('late main import after load immediately registers service worker and starts update watcher', () => {
    const target = new EventTarget(), registerAndWatch = vi.fn();
    const addListener = vi.spyOn(target, 'addEventListener');
    target.dispatchEvent(new Event('load')); // module was not present yet
    afterPageLoad(registerAndWatch, { readyState: 'complete' }, target as unknown as Window);
    expect(registerAndWatch).toHaveBeenCalledTimes(1);
    expect(addListener).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('load'));
    expect(registerAndWatch).toHaveBeenCalledTimes(1);
  });

  it.each(['loading', 'interactive'] as const)('ordinary main arrives while %s, waits for load exactly once', readyState => {
    const target = new EventTarget(), registerAndWatch = vi.fn();
    afterPageLoad(registerAndWatch, { readyState }, target as unknown as Window);
    expect(registerAndWatch).not.toHaveBeenCalled();
    target.dispatchEvent(new Event('load'));
    expect(registerAndWatch).toHaveBeenCalledTimes(1);
    target.dispatchEvent(new Event('load'));
    expect(registerAndWatch).toHaveBeenCalledTimes(1);
  });
});
