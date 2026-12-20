/// <reference path="../../virtual-modules.d.ts" />
import "virtual:marko-run/__marko-run__router.js";
import { fetch } from "@marko/run/router";
import { controller, startBackend } from "../../di/backend.js";
import { discovered } from "../../di/discovered.js";
import type { DomainEvent } from "../../DomainEvent.js";
import { EventController } from "../../messaging/EventController.js";
import { MessageBus } from "../../messaging/MessageBus.js";
import { Rooms } from "../../messaging/Rooms.js";
import type { StartController } from "../../messaging/StartController.js";
import type { TimerController } from "../../messaging/TimerController.js";
import { FakeMessageBus } from "../shared/FakeMessageBus.js";

type EventControllerClass = abstract new (...args: never[]) => EventController;

/** A message that a room received: its room, the name of its event and its data; `ends` marks the last message, which ended the room. */
export type RoomMessage = { readonly room: string; readonly event: string; readonly data: unknown; readonly ends?: true };

/** The rooms of the backend, which also keep each message that a room receives: the test of an event controller reads them. */
class RecordingRooms extends Rooms {
  readonly received: RoomMessage[] = [];

  override to(room: string) {
    const connections = super.to(room);
    return {
      emit: (event: string, data: unknown) => {
        this.received.push({ room, event, data });
        connections.emit(event, data);
      },
      end: (event: string, data: unknown) => {
        this.received.push({ room, event, data, ends: true });
        connections.end(event, data);
      }
    };
  }
}

/**
 * The real routes and controllers, over a bus that only records: each test says what the application answers. The handlers never run, and
 * nothing starts: no start controller, no timer, and no event controller hears the handlers. A test runs a start (`start`) or a turn of a
 * timer (`tick`), and gives an event to the event controllers (`hear`).
 */
export function startPresentationApplication() {
  const reportedErrors: unknown[] = [];
  const reportError = (error: unknown) => { reportedErrors.push(error); };
  const backend = startBackend({ reportError });
  const messageBus = backend.use(MessageBus, new FakeMessageBus());
  const rooms = backend.use(Rooms, new RecordingRooms(reportError));
  const eventControllers = Object.values(discovered.contexts).flatMap(context => context.controllers)
    .filter((type): type is EventControllerClass => type.prototype instanceof EventController);

  return {
    messageBus,
    reportedErrors,
    /**
     * The dependency that the controllers get from now on, in place of the one that its entry gives: a test gives it before it uses the
     * app, and keeps the fake that `use` gives back, as a FakeScheduler that it moves forward.
     */
    use: backend.use,
    /** The rooms of the backend: a test writes a message to a room, as an event controller does, and reads what each room received. */
    rooms,
    /** Gives an event to each event controller, as the kernel does when a handler publishes it. */
    hear(event: DomainEvent): void {
      for (const type of eventControllers) controller(type).hear(event);
    },
    /** Runs the start of a start controller, as the kernel does when the backend starts. */
    async start(starting: abstract new (...args: never[]) => StartController<object>): Promise<void> {
      await controller(starting).start();
    },
    /** Runs one turn of a timer controller, as the kernel does while the server runs. Gives its rhythm. */
    async tick(timer: abstract new (...args: never[]) => TimerController<object>): Promise<number> {
      const turn = controller(timer);
      await turn.tick();
      return turn.every;
    },
    async fetch(request: Request): Promise<Response> {
      const response = await fetch(request, {} as never);
      if (!response) throw new Error(`No route answers ${request.method} ${new URL(request.url).pathname}`);
      return response;
    }
  };
}
