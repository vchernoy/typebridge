/** Synthetic DOM and parts for the tests of the Live Share owner controls. Test-only. */
import { vi } from 'vitest';
import type { OwnedLiveCopy } from '../account/live-share-discovery';
import type { LiveIdentity } from '../account/live-share-protocol';

export class ElementNode extends EventTarget {
  children: ElementNode[] = [];
  parent?: ElementNode;
  attributes = new Map<string, string>();
  disabled = false; hidden = false; checked = false;
  id = ''; className = ''; type = ''; value = ''; scrollTop = 0;
  private text = '';
  constructor(readonly tagName: string) { super(); }
  get textContent(): string { return this.text + this.children.map(child => child.textContent).join(''); }
  set textContent(text: string) { this.text = text; this.replaceChildren(); }
  get isConnected(): boolean { return this.tagName === 'body' || this.parent?.isConnected === true; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  append(...nodes: ElementNode[]) { for (const node of nodes) { node.remove(); this.children.push(node); node.parent = this; } }
  replaceChildren(...nodes: ElementNode[]) { for (const child of this.children) child.parent = undefined; this.children = []; this.append(...nodes); }
  after(node: ElementNode) { const parent = this.parent; if (!parent) return; node.remove(); parent.children.splice(parent.children.indexOf(this) + 1, 0, node); node.parent = parent; }
  remove() { if (this.parent) { const p = this.parent; this.parent = undefined; p.children = p.children.filter(child => child !== this); } }
  all(): ElementNode[] { return [this, ...this.children.flatMap(child => child.all())]; }
  querySelector(selector: string): ElementNode | undefined { return this.all().find(node => selector.startsWith('#') ? node.id === selector.slice(1) : node.tagName === selector); }
  focus() {}
  showModal() {}
  close() { this.dispatchEvent(new Event('close')); }
  click() { if (!this.disabled && this.isConnected) this.dispatchEvent(new Event('click')); }
}

export function fakeDocument() {
  const body = new ElementNode('body');
  const document = { body, querySelector: (selector: string) => body.querySelector(selector), createElement: (tag: string) => new ElementNode(tag), createTextNode: (text: string) => { const node = new ElementNode('#text'); node.textContent = text; return node; } };
  vi.stubGlobal('document', document);
  const container = new ElementNode('div'); body.append(container);
  return { document: document as unknown as Document, body, container, button: (label: string) => {
    const button = container.all().find(node => node.tagName === 'button' && node.textContent === label);
    if (!button) throw new Error('Missing control: ' + label);
    return button;
  }, status: () => container.all().find(node => node.attributes.get('role') === 'status')?.textContent ?? '' };
}

const hex = (digit: string): string => digit.repeat(32);

/** A head of the copy whose id is `digit` repeated. */
export const liveIdentity = (digit = 'a', changes: Partial<LiveIdentity> = {}): LiveIdentity => (
  { id: hex(digit), generation: hex('1'), revision: 2, commitId: hex('2'), epoch: 1, ...changes });

/** Its row in the listing, with an active Edit link. */
export const listedCopy = (digit = 'a', changes: Partial<OwnedLiveCopy> = {}): OwnedLiveCopy => (
  { ...liveIdentity(digit), originalId: 'original', role: 'edit', grantPresent: true, expiresAt: 1, updatedAt: 0, continuedFrom: null, continuedTo: null, ...changes });

/** A lifetime that the test ends, as a lock of the account would. */
export function testLifetime() {
  const life = new AbortController();
  const active = () => !life.signal.aborted;
  return { signal: life.signal, active, ensure: () => { if (!active()) throw new Error('ended'); }, end: () => life.abort() };
}
