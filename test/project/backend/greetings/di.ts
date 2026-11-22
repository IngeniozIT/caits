import type { Container } from "@ingenioz-it/caits/di/Container";
import { Greeter } from "./domain/port/greeter/Greeter.js";
import { PoliteGreeter } from "./infra/greeter/polite-greeter.js";

export default (container: Container) => {
  container.setLazy(Greeter, () => new PoliteGreeter("Hello"));

  container.inEnvironment("dev", container => {
    container.setLazy(Greeter, () => new PoliteGreeter("Hi"));
  });
};
