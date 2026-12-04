import { flushPromises } from "../shared/time.js";

type Mountable = { mount(input: unknown, container: Element): { update(input: unknown): void; destroy(): void } };

export async function mountTemplate(template: unknown, input: unknown = {}) {
  const container = document.createElement("div");
  document.body.append(container);
  const instance = (template as Mountable).mount(input, container);
  await settle();
  return { container, instance, async update(next: unknown) { instance.update(next); await settle(); }, async destroy() { instance.destroy(); await settle(); container.remove(); } };
}

/**
 * A turn of the page: the promises are done, as the store and the fake message bus answer in them; then a message of a MessageChannel
 * comes, after the frame of happy-dom, a setImmediate, after which Marko renders once more, with a message of its own.
 */
async function turn(): Promise<void> {
  await flushPromises();
  await new Promise<void>(resolve => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(undefined);
  });
}

/**
 * Waits until the page changes no more: the store answered, Marko rendered, and a whole turn passed without a change of the page. It waits
 * for no timer: a view that waits for time gets it from a port. A page that keeps changing for 100 turns fails the test.
 */
export async function settle(): Promise<void> {
  let changed = true;
  const observer = new MutationObserver(() => { changed = true; });
  observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  try {
    for (let turns = 0; changed; turns++) {
      if (turns === 100) throw new Error("The page keeps changing: settle waits for a page that changes no more.");
      changed = false;
      await turn();
    }
  } finally {
    observer.disconnect();
  }
}

export const press = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) throw new Error(`press clicks an HTML element of the page, but the test gave ${element ? `<${element.localName}>` : String(element)}.`);
  element.click();
  await settle();
};
