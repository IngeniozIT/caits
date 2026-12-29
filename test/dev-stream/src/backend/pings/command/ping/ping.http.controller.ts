import { Controller } from "@ingenioz-it/caits/messaging/Controller";
import type { MessageBus } from "@ingenioz-it/caits/messaging/MessageBus";
import type { Request } from "@ingenioz-it/caits/messaging/Request";
import type { Rooms } from "@ingenioz-it/caits/messaging/Rooms";
import { PingCommand, type PingOutput } from "./ping.dto.js";

export class PingHttpController extends Controller<PingCommand, PingOutput> {
  constructor(bus: MessageBus, private readonly rooms: Rooms) {
    super(bus);
  }

  protected toDto(request: Request): PingCommand {
    this.rooms.join(request, "pings");
    return new PingCommand();
  }

  protected toResponse(_output: PingOutput, request: Request): Response {
    return this.rooms.stream(request, { event: "started", data: {} });
  }
}
