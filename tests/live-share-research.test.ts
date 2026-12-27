import assert from "node:assert/strict";
import { test } from "vitest";
import {
  createTab,
  changeMode,
  setAvailability,
  beginPoll,
  finishPoll,
  edit,
  resolveByReload,
  save,
  acceptOwnSave,
  revoke,
  reissue,
  type Share,
  type Tab,
  type Document,
} from "../docs/research/live-share-state";

// Not a production network or security test: a pure revision state contract.
test("Live Share research: shared revision, independent windows, stale edits, and revoke/reissue", () => {
  let count = 0;
  const eq = (a: unknown, b: unknown) => {
    assert.deepEqual(a, b);
    count++;
  };
  const initial = {
    head: { documentId: "synthetic", generation: "g1", revision: 1, commitId: "c1", epoch: 1 },
    source: "first",
  };
  let share: Share = { document: initial, role: "edit", usedCommitIds: new Set([initial.head.commitId]) };
  let aEdit = createTab(initial, "edit", "edit"),
    aRendered = createTab(initial, "edit", "rendered");
  let bEdit = createTab(initial, "edit", "edit"),
    viewer = createTab(initial, "view", "edit");
  function receive(t: Tab, remote: Document | null): Tab {
    const started = beginPoll(t);
    return started.activeRequest === null ? started : finishPoll(started, started.activeRequest, remote);
  }
  eq(viewer.mode, "rendered");
  eq(edit(viewer, "cannot"), viewer);
  eq(changeMode(viewer, "edit"), viewer);
  eq(aEdit.mode, "edit");
  eq(aRendered.mode, "rendered");
  eq(changeMode(aRendered, "edit").mode, "edit");
  eq(edit(aRendered, "cannot"), aRendered);
  bEdit = edit(bEdit, "second");
  const bBase = bEdit.base.head;
  share = save(share, bBase, bEdit.draft!, "c2")!;
  bEdit = acceptOwnSave(bEdit, bBase, "second", share.document);
  aEdit = receive(aEdit, share.document);
  aRendered = receive(aRendered, share.document);
  viewer = receive(viewer, share.document);
  eq(bEdit.draft, null);
  eq(aEdit.base.source, "second");
  eq(aRendered.base.source, "second");
  eq(viewer.base.source, "second");
  eq(aEdit.mode, "edit");
  eq(aRendered.mode, "rendered");
  aEdit = edit(aEdit, "third");
  const aBase = aEdit.base.head;
  eq(save(share, aBase, aEdit.draft!, "c1"), null); // Cannot reuse an earlier commit.
  share = save(share, aBase, aEdit.draft!, "c3")!;
  eq(receive(createTab(initial, "view", "rendered"), share.document).base.source, "third");
  aEdit = acceptOwnSave(aEdit, aBase, "third", share.document);
  aRendered = receive(aRendered, share.document);
  bEdit = receive(bEdit, share.document);
  eq(aRendered.base.source, "third");
  eq(bEdit.base.source, "third");
  aEdit = edit(aEdit, "unsaved local");
  eq(changeMode(aEdit, "rendered"), aEdit);
  bEdit = edit(bEdit, "fourth");
  const b2 = bEdit.base.head;
  share = save(share, b2, bEdit.draft!, "c4")!;
  bEdit = acceptOwnSave(bEdit, b2, "fourth", share.document);
  eq(bEdit.base.source, "fourth");
  eq(bEdit.draft, null);
  aEdit = receive(aEdit, share.document);
  aRendered = receive(aRendered, share.document);
  eq(aEdit.draft, "unsaved local");
  eq(aEdit.base.source, "third");
  eq(aEdit.pending?.source, "fourth");
  eq(aRendered.base.source, "fourth");
  eq(save(share, aEdit.base.head, aEdit.draft!, "stale"), null);
  eq(resolveByReload(aEdit).base.source, "fourth");
  eq(resolveByReload(aEdit).draft, null);
  let inFlight = beginPoll(aRendered);
  eq(beginPoll(inFlight), inFlight);
  const oldRequest = inFlight.activeRequest!;
  aRendered = setAvailability(inFlight, false, true);
  eq(beginPoll(aRendered), aRendered);
  share = save(share, share.document.head, "fifth", "c5")!;
  eq(finishPoll(aRendered, oldRequest, share.document), aRendered);
  eq(aRendered.base.source, "fourth");
  aRendered = setAvailability(aRendered, true, false);
  eq(beginPoll(aRendered), aRendered);
  aRendered = setAvailability(aRendered, true, true);
  inFlight = beginPoll(aRendered);
  eq(finishPoll(inFlight, oldRequest, share.document), inFlight);
  aRendered = finishPoll(inFlight, inFlight.activeRequest!, share.document);
  eq(aRendered.base.source, "fifth");
  eq(receive(aRendered, initial).base.source, "fifth");
  eq(receive(aRendered, null).base.source, "fifth");
  const dirty = edit(createTab(share.document, "edit", "edit"), "sent");
  const expected = dirty.base.head;
  const saved = save(share, expected, "sent", "c6")!;
  const typedMore = edit(dirty, "typed during save");
  const accepted = acceptOwnSave(typedMore, expected, "sent", saved.document);
  eq(accepted.base.source, "sent");
  eq(accepted.draft, "typed during save");
  eq(acceptOwnSave(typedMore, initial.head, "sent", saved.document), typedMore);
  share = saved;
  eq(revoke(share, initial.head), null);
  const closed = revoke(share, share.document.head)!;
  eq(closed.role, null);
  eq(save(closed, closed.document.head, "blocked", "c7"), null);
  eq(reissue(closed, closed.document.head, "view", "c1"), null);
  eq(reissue(closed, closed.document.head, "view", "c6"), null);
  const issued = reissue(closed, closed.document.head, "view", "c7")!;
  eq([...issued.usedCommitIds], ["c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
  eq(issued.document.head.documentId, initial.head.documentId);
  eq(issued.document.head.epoch, 2);
  eq(issued.role, "view");
  eq(save(issued, issued.document.head, "blocked", "c8"), null);
  eq(reissue(issued, issued.document.head, "edit", "c8"), null);
  eq(save(issued, share.document.head, "old epoch", "c8"), null);
  eq(receive(aRendered, issued.document).base.source, "fifth"); // replacement link must be opened afresh
  eq(save({ ...share, role: "view" }, share.document.head, "blocked", "c8"), null);
  assert.equal(count, 53);
});
