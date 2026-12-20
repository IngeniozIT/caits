import { describe, expect, test } from "vitest";
import { InProcessMessageBus, UnknownInputError } from "./InProcessMessageBus.js";
import { StartController } from "./StartController.js";

class Watch {
  constructor(readonly folder: string) {}
}

class WatchingController extends StartController<Watch> {
  protected toDto(): Watch {
    return new Watch("notes");
  }
}

class BrokenController extends StartController<Watch> {
  protected toDto(): Watch {
    throw new RangeError("no folder to watch");
  }
}

function busDoing(execute: (dto: Watch) => Promise<unknown>) {
  const received: Watch[] = [];
  const reported: unknown[] = [];
  const bus = new InProcessMessageBus();
  bus.subscribe(Watch, dto => {
    received.push(dto);
    return execute(dto);
  });
  return { received, reported, bus, report: (error: unknown) => { reported.push(error); } };
}

describe("StartController", () => {
  test("gives the bus its DTO, and waits for its handler", async () => {
    let done = false;
    const { received, reported, bus, report } = busDoing(async () => { await Promise.resolve(); done = true; });
    await new WatchingController(bus, report).start();
    expect(received).toEqual([new Watch("notes")]);
    expect(done).toBe(true);
    expect(reported).toEqual([]);
  });

  test("reports an error of its handler or of its DTO, and never throws it: the backend starts anyway", async () => {
    const failure = new Error("the handler failed");
    const { received, reported, bus, report } = busDoing(() => Promise.reject(failure));
    await new WatchingController(bus, report).start();
    await new BrokenController(bus, report).start();
    expect(received).toEqual([new Watch("notes")]);
    expect(reported).toEqual([failure, new RangeError("no folder to watch")]);
  });

  test("reports to the console when nobody says where", async () => {
    const errors: unknown[] = [];
    const original = console.error;
    console.error = (error: unknown) => { errors.push(error); };
    try {
      await new WatchingController(new InProcessMessageBus()).start();
    } finally {
      console.error = original;
    }
    expect(errors).toEqual([new UnknownInputError("Watch")]);
  });
});
