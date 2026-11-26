import lines from "../../../test/project/backend/greetings/context-map.js";
import { share } from "../../messaging/ContextMap.js";
import { Greeted } from "../../../test/project/backend/greetings/domain/event/Greeted.js";
import { PersonGreeted } from "../../../test/project/backend/shared/domain/event/PersonGreeted.js";
import { contextMapScenario, describe, expect, test } from "./context-map.js";

describe("the scenario of a context map test", () => {
  test("passes when the lines convert the event of the context to the events of shared that the test expects", () => {
    contextMapScenario(lines).expectTheEvent(new Greeted("Ada")).toBeConvertedTo(new PersonGreeted("Ada"));
  });

  test("an event of shared other than the test expects fails it, and names the events that the lines give", () => {
    const scenario = contextMapScenario(lines).expectTheEvent(new Greeted("Ada"));
    expect(() => { scenario.toBeConvertedTo(new PersonGreeted("Bob")); }).toThrow("the events of shared that the lines give");
  });

  test("an event that no line shares fails a test that expects an event of shared", () => {
    expect(() => { contextMapScenario([]).expectTheEvent(new Greeted("Ada")).toBeConvertedTo(new PersonGreeted("Ada")); }).toThrow("the events of shared that the lines give");
  });

  test("a line that fails fails the test, and names the error that the backend reported", () => {
    const failing = [share(Greeted, () => { throw new Error("no voice"); })];
    expect(() => { contextMapScenario(failing).expectTheEvent(new Greeted("Ada")).toBeConvertedTo(); }).toThrow("the errors that the backend reported");
  });
});
