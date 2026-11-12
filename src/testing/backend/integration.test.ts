import { vi } from "vitest";
import { GreetCommand, GreetOutput } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { expect, productionBackend, test } from "./integration.js";

// A test.di.ts that replaces the Greeter of greetings, which the production backend never reads.
vi.mock("virtual:kernel/backend-test", async () => {
  const { bind } = await import("../../di/Container.js");
  const { Greeter } = await import("../../../test/project/backend/greetings/domain/port/greeter/Greeter.js");
  return { bindings: { "/test/project/backend/greetings/test.di.ts": [bind(Greeter).toValue({ greet: (name: string) => `Hi ${name}, from the test.di.ts` })] } };
});

test("builds the whole backend with the real infra implementations, never those of the test.di.ts files", async () => {
  await expect(productionBackend().send(new GreetCommand("Ada"))).resolves.toStrictEqual(new GreetOutput("Hello, Ada"));
});
