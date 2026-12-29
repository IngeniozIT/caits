import type { EventPublisher } from "@ingenioz-it/caits/messaging/EventPublisher";
import { Pinged } from "../../domain/event/Pinged.js";
import { PingOutput, type PingCommand } from "./ping.dto.js";

export class PingHandler {
  constructor(private readonly events: EventPublisher<Pinged>) {}

  execute(_command: PingCommand): Promise<PingOutput> {
    this.events.publish(new Pinged());
    return Promise.resolve(new PingOutput());
  }
}
