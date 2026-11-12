import { GreetCommand } from "../../../test/project/backend/greetings/command/greet/greet.dto.js";
import { backendTest, expect } from "./context-map.js";

backendTest("gives each test of a flow an app whose contexts share their events with their context maps", async ({ app }) => {
  await app.send(new GreetCommand("Ada"));
  expect(app.publishedNames()).toStrictEqual(["PersonGreeted"]);
});
