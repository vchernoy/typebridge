import { describe, expect, it } from 'vitest';
import { deleteDisabledReason, type DeleteAccess } from './delete-reason';

const editing: DeleteAccess = { viewMode: false, rendered: false, editBlock: '', transferFrozen: false };

describe('deleteDisabledReason (#459)', () => {
  it('has nothing to explain while this window edits the document', () => {
    expect(deleteDisabledReason(editing)).toBe('');
  });

  it('names the read-only comparison window first', () => {
    expect(deleteDisabledReason({ ...editing, viewMode: true, rendered: true, editBlock: 'busy' })).toBe('Read-only view. Delete it from the window that edits it.');
  });

  it('asks to switch to Edit while Preview is shown', () => {
    expect(deleteDisabledReason({ ...editing, rendered: true })).toBe('Switch to Edit to delete this document.');
    expect(deleteDisabledReason({ ...editing, rendered: true, editBlock: 'busy' })).toBe('Switch to Edit to delete this document.');
  });

  it('says another window is editing when ownership is held or lost elsewhere', () => {
    expect(deleteDisabledReason({ ...editing, editBlock: 'busy' })).toBe('Another window is editing this document.');
    expect(deleteDisabledReason({ ...editing, editBlock: 'lost' })).toBe('Another window is editing this document.');
  });

  it('explains browsers and errors that keep every document read-only', () => {
    expect(deleteDisabledReason({ ...editing, editBlock: 'unsupported' })).toMatch(/^Read-only: this browser cannot lock/);
    expect(deleteDisabledReason({ ...editing, editBlock: 'error' })).toBe('Read-only: reload to try editing again.');
  });

  it('asks to wait while editing moves, whatever the block was before', () => {
    const wait = 'Wait a moment: this window is getting ready to edit.';
    expect(deleteDisabledReason({ ...editing, transferFrozen: true })).toBe(wait);
    expect(deleteDisabledReason({ ...editing, editBlock: 'busy', transferFrozen: true })).toBe(wait);
  });
});
