import { describe, expect, it } from 'vitest';
import type { RenderMessage } from '@vchernoy/remark-active';
import { sourceLineMarks } from './source-gutter';

describe('sourceLineMarks', () => {
  it('keeps unique, valid logical lines and lets error win over warning regardless of order', () => {
    const message = (line: number | undefined, severity: 'warning' | 'error'): RenderMessage => ({ line, severity, message: 'test' });
    expect([...sourceLineMarks(3, [
      message(undefined, 'error'), message(0, 'error'), message(4, 'error'), message(1.5, 'error'),
      message(NaN, 'error'), message(1, 'warning'), message(1, 'error'), message(1, 'warning'),
      message(3, 'error'), message(3, 'warning'), message(2, 'warning'),
    ])]).toEqual([
      [1, { severity: 'error', count: 3 }],
      [3, { severity: 'error', count: 2 }],
      [2, { severity: 'warning', count: 1 }],
    ]);
  });
});
