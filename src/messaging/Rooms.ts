import { reportToConsole, type ReportError } from "./ReportError.js";
import { whenAnswered, type Request } from "./Request.js";
import { ROOMS_ENDED, SSE_HEADERS, sseComment, sseEventOf, type ServerSentEvent } from "./sse.js";
import type { Socket } from "./upgrades.js";
import { systemScheduler, type Scheduler } from "../time/Scheduler.js";

/** How long a stream may stay silent before a comment keeps its connection alive, in milliseconds. */
const KEEP_ALIVE_MS = 15_000;

/** The comment that keeps a silent stream alive: a client of the browser ignores it. */
const KEEP_ALIVE = sseComment("keep-alive");

/** The last text of a stream whose last room ended. */
const ROOMS_ENDED_COMMENT = sseComment(ROOMS_ENDED);

/** The code of a WebSocket that closes because the server stops: its client comes back to the next one. */
const GOING_AWAY = 1001;

/** A message of a room, as each kind of connection writes it: a server-sent event in a stream, JSON in a socket. */
type Message = { readonly stream: string; readonly socket: string };

/** The message of this event and data, written once for all the streams and once for all the sockets. */
const messageOf = (event: string, data: unknown): Message => ({ stream: sseEventOf({ event, data }), socket: JSON.stringify({ event, data }) });

/**
 * What an open connection does: it writes a message, and it ends when the backend stops, or when its client left. A stream also ends
 * when the last of its rooms ends (`endWithItsRooms`), and tells its client not to connect again; a socket stays open, since its client
 * also sends messages.
 */
type Open = { readonly write: (message: Message) => void; readonly end: () => void; readonly endWithItsRooms?: () => void };

/**
 * The connection of a client, from the request that asks for it. Until it opens, it keeps the messages of its rooms, and whether the
 * last of its rooms ended (`roomsEnded`): a stream then ends once it opened.
 */
type Connection = { readonly rooms: Set<string>; readonly waiting: Message[]; open?: Open; roomsEnded?: boolean };

/**
 * The rooms of the backend: a room is a name, and the connections that joined it. A controller joins a room with its request, and an
 * event controller writes a message to a room: each connection of the room gets it, in the order of the messages. A connection is a
 * stream of server-sent events (`stream`) or a WebSocket, which a socket controller opens. A connection that joined a room before it
 * opened gets, once it opens, the messages that the room received meanwhile.
 * - A message that a client gets twice is the concern of the app: an update that came while the state was read may be in the state
 *   already. A message that replaces a value (item 3 is "done") is safe to get twice; a message that adds to a list is not.
 * - A connection that ends leaves its rooms. When the backend stops, each stream ends and each socket closes (1001): the client
 *   connects again, to the next backend.
 * - A room that ends writes its last message (`to(room).end`), as the end of an answer that the client follows: each connection leaves
 *   the room, and a stream that follows no other room ends, with the comment that tells `followFeed` not to connect again. A socket
 *   stays open.
 */
export class Rooms {
  private readonly connections = new Map<Request, Connection>();
  /** The requests whose connection ended: they join no room. */
  private readonly gone = new WeakSet<Request>();
  private ended = false;

  constructor(private readonly reportError: ReportError = reportToConsole, private readonly scheduler: Pick<Scheduler, "wait"> = systemScheduler) {}

  /**
   * The connection of this request gets the messages of the room from now on: kept until it opens, then written. A connection that
   * ended joins no room: nothing would read what the room keeps for it.
   */
  join(request: Request, room: string): void {
    if (!this.gone.has(request)) this.connectionOf(request).rooms.add(room);
  }

  /** The connection of this request gets the messages of the room no more. */
  leave(request: Request, room: string): void {
    this.connections.get(request)?.rooms.delete(room);
  }

  /**
   * The response that opens a stream of server-sent events for this request: it writes `first`, then the messages that its rooms
   * received since it joined them, then each message that they receive. A comment keeps a silent stream alive. The stream ends when
   * the client leaves, when the backend stops, and when the last of its rooms ends (`to(room).end`): its last text is then the comment
   * `rooms-ended` (ROOMS_ENDED), and `followFeed` does not connect again.
   */
  stream(request: Request, first: ServerSentEvent): Response {
    const start = sseEventOf(first);
    const encoder = new TextEncoder();
    let silence = new AbortController();
    const leave = () => {
      silence.abort();
      this.close(request);
    };
    const body = new ReadableStream<Uint8Array>({
      start: stream => {
        const write = (text: string) => {
          stream.enqueue(encoder.encode(text));
          // The silence counts from the last text written.
          silence.abort();
          silence = new AbortController();
          const { signal } = silence;
          void this.scheduler.wait(KEEP_ALIVE_MS, signal).then(() => { if (!signal.aborted) write(KEEP_ALIVE); });
        };
        const end = () => {
          leave();
          stream.close();
        };
        write(start);
        this.opened(request, {
          write: message => { write(message.stream); },
          end,
          endWithItsRooms: () => {
            write(ROOMS_ENDED_COMMENT);
            end();
          }
        });
      },
      cancel: leave
    });
    return new Response(body, { status: 200, headers: SSE_HEADERS });
  }

  /**
   * What writes a message to each connection of the room: its event, and its data, a value of JSON. `end` writes the last message of
   * the room: each connection then leaves the room, and a stream that follows no other room ends.
   */
  to(room: string): { emit(event: string, data: unknown): void; end(event: string, data: unknown): void } {
    return {
      emit: (event, data) => {
        const message = messageOf(event, data);
        for (const connection of this.connections.values()) if (connection.rooms.has(room)) this.give(connection, message);
      },
      end: (event, data) => {
        const message = messageOf(event, data);
        for (const connection of this.connections.values()) {
          if (!connection.rooms.has(room)) continue;
          this.give(connection, message);
          connection.rooms.delete(room);
          if (connection.rooms.size === 0) this.lastRoomEnded(connection);
        }
      }
    };
  }

  /** A socket controller opened the socket of this request: the socket gets the messages of its rooms. */
  open(request: Request, socket: Socket): void {
    this.opened(request, {
      write: message => { socket.send(message.socket); },
      end: () => { socket.close(GOING_AWAY, "The server stops"); }
    });
  }

  /** The connection of this request ended: it leaves its rooms. */
  close(request: Request): void {
    this.connections.delete(request);
    this.gone.add(request);
  }

  /** The backend stops: each stream ends, and each socket closes. A connection that opens after it ends at once. */
  end(): void {
    this.ended = true;
    for (const connection of this.connections.values()) connection.open?.end();
  }

  /** The last room of the connection ended: a stream ends, at once when it is open, else once it opens. */
  private lastRoomEnded(connection: Connection): void {
    connection.roomsEnded = true;
    connection.open?.endWithItsRooms?.();
  }

  private connectionOf(request: Request): Connection {
    const known = this.connections.get(request);
    if (known) return known;
    const connection: Connection = { rooms: new Set(), waiting: [] };
    this.connections.set(request, connection);
    // An answer that opens no stream and no socket, as an error of the handler, lets the connection go.
    whenAnswered(request, () => { if (connection.open === undefined) this.close(request); });
    return connection;
  }

  /**
   * The connection of a request opened: it gets what its rooms received meanwhile. It ends when its client leaves, and at once when
   * the client left already, when the backend stops, or, for a stream, when the last of its rooms ended and it joined no other room.
   */
  private opened(request: Request, open: Open): void {
    const connection = this.connectionOf(request);
    connection.open = open;
    for (const message of connection.waiting.splice(0)) this.give(connection, message);
    request.signal.addEventListener("abort", () => { if (this.connections.has(request)) open.end(); });
    if (request.signal.aborted || this.ended) open.end();
    else if (connection.roomsEnded === true && connection.rooms.size === 0) open.endWithItsRooms?.();
  }

  /** A connection that is not open yet keeps the message. A write that fails is reported: the other connections get the message. */
  private give(connection: Connection, message: Message): void {
    if (connection.open === undefined) {
      connection.waiting.push(message);
      return;
    }
    try {
      connection.open.write(message);
    } catch (error) {
      this.reportError(error);
    }
  }
}
