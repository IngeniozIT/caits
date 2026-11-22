import { EventController, on } from "@ingenioz-it/caits/messaging/EventController";
import { Greeted } from "../../domain/event/Greeted.js";

export class GreetEventController extends EventController {
  protected readonly listens = [
    on(Greeted, event => { this.rooms.to("greetings").emit("greeted", { name: event.name }); })
  ];
}
