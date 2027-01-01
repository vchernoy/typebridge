/** Just enough of the DOM for the unit tests of dialog parts, which run without a browser. */
export class TestElement extends EventTarget {
  id = '';
  className = '';
  value = '';
  placeholder = '';
  checked = false;
  disabled = false;
  hidden = false;
  open = false;
  readonly attributes = new Map<string, string>();
  private nodes: (TestElement | string)[] = [];

  get textContent(): string { return this.nodes.map(node => (typeof node === 'string' ? node : node.textContent)).join(''); }
  set textContent(text: string) { this.nodes = [text]; }
  append(...nodes: (TestElement | string)[]): void { this.nodes.push(...nodes); }
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  querySelector(): TestElement | null { return null; }
  focus(): void { this.dispatchEvent(new Event('focus')); }
  select(): void { this.dispatchEvent(new Event('select')); }

  /** The element with this id, here or inside. */
  find(id: string): TestElement | undefined { return this.first(element => element.id === id); }
  /** The first element with this class, here or inside. */
  findClass(name: string): TestElement | undefined { return this.first(element => element.className.split(' ').includes(name)); }

  private first(matches: (element: TestElement) => boolean): TestElement | undefined {
    if (matches(this)) return this;
    for (const node of this.nodes) {
      const found = typeof node === 'string' ? undefined : node.first(matches);
      if (found) return found;
    }
    return undefined;
  }
}

export const testDocument = { createElement: (): TestElement => new TestElement() };

/** The parts return DOM elements; here they are test elements. */
export const asTest = (element: HTMLElement): TestElement => element as unknown as TestElement;
