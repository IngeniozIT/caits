// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import { flushPromises } from "../shared/time.js";
import { mountTemplate, press, settle } from "./marko.js";

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** A page that changes `times` times, once each time the promises are done, as a view does while it renders. */
function changing(times: number, change: (step: number) => void) {
  let steps = 0;
  let stopped = false;
  const run = async () => {
    while (steps < times) {
      await flushPromises();
      if (stopped) return;
      change(++steps);
    }
  };
  void run();
  return { get steps() { return steps; }, stop: () => { stopped = true; } };
}

/** An element of the page, whose changes a test makes. */
function placed<Tag extends keyof HTMLElementTagNameMap>(tag: Tag): HTMLElementTagNameMap[Tag] {
  return document.body.appendChild(document.createElement(tag));
}

/** The ports of MessageChannel that the process keeps open. A port closes at the end of a turn of the event loop, after a flush. */
async function openPorts(): Promise<number> {
  await flushPromises();
  await flushPromises();
  return process.getActiveResourcesInfo().filter(resource => resource === "MessagePort").length;
}

describe("settle", () => {
  test.each([
    ["its nodes", () => { const list = placed("ul"); return () => { list.append(document.createElement("li")); }; }],
    ["its attributes", () => { const box = placed("div"); return (step: number) => { box.setAttribute("data-step", String(step)); }; }],
    ["its texts", () => { const text = placed("p").appendChild(document.createTextNode("")); return (step: number) => { text.data = String(step); }; }]
  ])("waits while %s change, until a whole turn passes without a change", async (_, page) => {
    const changes = changing(20, page());

    await settle();

    expect(changes.steps).toBe(20);
  });

  test("fails a page that keeps changing for 100 turns, and says so", async () => {
    const paragraph = placed("p");
    const changes = changing(1000, step => { paragraph.textContent = String(step); });

    await expect(settle()).rejects.toThrow("The page keeps changing: settle waits for a page that changes no more.");
    changes.stop();
  });

  test("closes the ports that it waits on: none keeps the process alive", async () => {
    const before = await openPorts();

    await settle();
    await settle();

    expect(await openPorts()).toBe(before);
  });

  test("stops watching the page once it returns, also when it fails", async () => {
    const watching = new Set<MutationObserver>();
    vi.stubGlobal("MutationObserver", class extends MutationObserver {
      override observe(target: Node, options?: MutationObserverInit): void {
        watching.add(this);
        super.observe(target, options);
      }
      override disconnect(): void {
        watching.delete(this);
        super.disconnect();
      }
    });
    const paragraph = placed("p");

    await settle();
    expect(watching.size).toBe(0);
    const changes = changing(1000, step => { paragraph.textContent = String(step); });
    await expect(settle()).rejects.toThrow("The page keeps changing");
    changes.stop();
    expect(watching.size).toBe(0);
  });
});

describe("mountTemplate", () => {
  test("places the template in a container of the page, and waits until it rendered", async () => {
    const template = {
      mount: (input: unknown, container: Element) => {
        void flushPromises().then(() => { container.textContent = (input as { greeting: string }).greeting; });
        return { update: () => undefined, destroy: () => undefined };
      }
    };

    const { container } = await mountTemplate(template, { greeting: "Bonjour" });

    expect([container.isConnected, container.textContent]).toEqual([true, "Bonjour"]);
  });
});

describe("press", () => {
  test("clicks the element, then waits until the page settled", async () => {
    const button = placed("button");
    const output = placed("output");
    button.addEventListener("click", () => { changing(3, step => { output.textContent = String(step); }); });

    await press(button);

    expect(output.textContent).toBe("3");
  });

  test("fails when the test gives no element to click", async () => {
    await expect(press(null)).rejects.toThrow(new Error("press clicks an HTML element of the page, but the test gave null."));
  });

  test("fails when the test gives an element that is not of HTML, and names it", async () => {
    await expect(press(document.createElementNS("http://www.w3.org/2000/svg", "svg"))).rejects.toThrow(new Error("press clicks an HTML element of the page, but the test gave <svg>."));
  });
});
