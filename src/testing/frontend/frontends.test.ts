// @vitest-environment happy-dom
import { join } from "node:path";
import { describe, expect, onTestFinished, test } from "vitest";
import { frontendOf } from "../../di/frontend.js";
import { GreetingsLoaded } from "../../../test/project/frontend/greetings/event/GreetingsLoaded.js";
import { GreetingsRequested } from "../../../test/project/frontend/greetings/event/GreetingsRequested.js";
import { ListGreetingsQuery } from "../../../test/project/frontend/greetings/query/list-greetings/list-greetings.dto.js";
import { GreetingsAsked } from "../../../test/project/frontend/shared/event/GreetingsAsked.js";
import { globalWith, mountView, testPresentation } from "./frontends.js";

/** The test runs as if its file were at this path, from the root of the project: the contexts of the kernel tests are in test/project. */
function testAt(path: string): void {
  const { testPath } = expect.getState();
  expect.setState({ testPath: join(process.cwd(), path) });
  onTestFinished(() => { expect.setState({ testPath }); });
}

const IN_GREETINGS = "test/project/frontend/greetings/presentation/view/greetings-list/GreetingsList.presentation.test.ts";

describe("testPresentation", () => {
  test("gives the store of the context of the test, which its path names: the DTOs that it sends go to sent, and the events of the bus to published", () => {
    testAt(IN_GREETINGS);
    const presentation = testPresentation();

    presentation.events.publish(new GreetingsRequested());
    presentation.events.publish(new GreetingsLoaded(["Hello"]));

    expect(presentation.sent).toStrictEqual([new ListGreetingsQuery()]);
    expect(presentation.published).toStrictEqual([new GreetingsRequested(), new GreetingsLoaded(["Hello"])]);
    expect(presentation.store?.getState()).toEqual({ greetings: { status: "loaded", data: ["Hello"] } });
  });

  test("a context without a store has none: a test reads the events that its views and its components publish", () => {
    testAt("test/project/frontend/shared/presentation/component/badge/badge.presentation.test.ts");
    const presentation = testPresentation();

    presentation.events.publish(new GreetingsAsked());

    expect(presentation.store).toBeUndefined();
    expect(presentation.published).toStrictEqual([new GreetingsAsked()]);
  });

  test("a test out of the contexts of the frontend has no presentation: it says where a test of a view lives", () => {
    testAt("test/project/backend/greetings/greet.test.ts");
    expect(() => testPresentation()).toThrow(`testPresentation reads the context of its test in the path of the test, but ${join(process.cwd(), "test/project/backend/greetings/greet.test.ts")} is in no context of the frontend: the test of a view or of a component lives in its context, in src/frontend/{context}/.`);
    expect.setState({ testPath: undefined });
    expect(() => testPresentation()).toThrow("but this test is in no context of the frontend");
  });
});

describe("globalWith", () => {
  test("gives the address of the page, and the presentation as the frontend of its context", () => {
    testAt(IN_GREETINGS);
    const presentation = testPresentation();

    const $global = globalWith(presentation, "http://localhost/greetings?page=2");

    expect([String($global.url), frontendOf($global, "greetings")]).toEqual(["http://localhost/greetings?page=2", presentation]);
    expect(String(globalWith(presentation).url)).toBe("http://localhost/");
  });

  test("takes only a presentation of testPresentation, which knows its context", () => {
    expect(() => globalWith({ events: new GreetingsRequested(), store: undefined, sent: [], published: [] } as never)).toThrow("globalWith takes the presentation that testPresentation() gives.");
  });
});

describe("mountView", () => {
  /** A view that writes "Greetings" in its container, and records its input, its update and its end. */
  const recordingView = () => {
    const mounted: { input?: Record<string, unknown>; updated?: unknown; destroyed: boolean } = { destroyed: false };
    const view = {
      mount: (input: Record<string, unknown>, container: Element) => {
        mounted.input = input;
        container.textContent = "Greetings";
        return { update: (next: unknown) => { mounted.updated = next; }, destroy: () => { mounted.destroyed = true; } };
      }
    };
    return { view, mounted };
  };
  const placedAtGreetings = (view: ReturnType<typeof recordingView>["view"]) => mountView(view, { input: { title: "Hi" }, url: "http://localhost/greetings" });

  test("places the view in the page with the presentation of the context of the test, its input and the address of the page", async () => {
    testAt(IN_GREETINGS);
    const { view, mounted } = recordingView();

    const placed = await placedAtGreetings(view);

    expect(placed.container.textContent).toBe("Greetings");
    expect(mounted.input).toEqual({ title: "Hi", $global: placed.$global });
    expect([String(placed.$global.url), frontendOf(placed.$global, "greetings").events]).toEqual(["http://localhost/greetings", placed.events]);
  });

  test("the store of the context of the test sends the DTOs of the events that the view publishes", async () => {
    testAt(IN_GREETINGS);
    const placed = await placedAtGreetings(recordingView().view);

    placed.events.publish(new GreetingsRequested());

    expect(placed.sent).toStrictEqual([new ListGreetingsQuery()]);
  });

  test("updates the view with its new input", async () => {
    testAt(IN_GREETINGS);
    const { view, mounted } = recordingView();
    const placed = await placedAtGreetings(view);

    await placed.update({ title: "Bye" });

    expect(mounted.updated).toEqual({ title: "Bye" });
  });

  test("destroys the view, and takes its container out of the page", async () => {
    testAt(IN_GREETINGS);
    const { view, mounted } = recordingView();
    const placed = await placedAtGreetings(view);

    await placed.destroy();

    expect([mounted.destroyed, placed.container.isConnected]).toEqual([true, false]);
  });

  test("a view without an input gets its $global, at the address of the home page", async () => {
    testAt(IN_GREETINGS);
    let given: unknown;
    const placed = await mountView({ mount: (input: unknown) => { given = input; return { update: () => undefined, destroy: () => undefined }; } });

    expect([given, String(placed.$global.url)]).toEqual([{ $global: placed.$global }, "http://localhost/"]);
  });
});
