import { EventController, on } from "@ingenioz-it/caits/messaging/EventController";
import { Pinged } from "../../domain/event/Pinged.js";

export class PingEventController extends EventController {
  protected readonly listens = [
    on(Pinged, () => { this.rooms.to("pings").end("pinged", {}); })
  ];
}
