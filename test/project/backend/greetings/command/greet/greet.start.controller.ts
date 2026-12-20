import { StartController } from "@ingenioz-it/caits/messaging/StartController";
import { GreetCommand } from "./greet.dto.js";

/** Greets everyone once, when the backend starts: the kernel starts it when the server boots. */
export class GreetStartController extends StartController<GreetCommand> {
  protected toDto(): GreetCommand {
    return new GreetCommand("everyone");
  }
}
