import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { checkArchitecture, sourcesOf } from "./architecture.mjs";
import { rules } from "../template/caits/architecture.mjs";
import { allowed } from "../template/caits/imports.mjs";

/** @import { Packages, Rule } from "./architecture.mjs" */

/** A component of the frontend context shared: a Marko tag, which the contexts place by its name. */
const BADGE = `export interface Input { label: string }

<strong>\${input.label}</strong>
`;

/** A template of a folder of tags at the root of src, which Marko finds from each template of src: it reaches another context, and the backend. */
const EVIL = 'import usersStore from "#frontend/users/presentation/store/usersStore.js";\nimport "#backend/notes/infra/note-repository/in-memory-note-repository.js";\n\n<p>Evil</p>\n';

/** A folder with these files on the disk, which the tests remove at their end. */
function folderWith(/** @type {Record<string, string>} */ files) {
  const folder = mkdtempSync(join(tmpdir(), "caits-architecture-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), text);
  }
  return folder;
}

/**
 * The files of the tests exist in memory, but those that Marko reads on the disk to find its tags: the marko.json of the frontend,
 * and the components of the frontend context shared, which it gives.
 */
const ROOT = folderWith({
  "src/frontend/marko.json": '{ "tags-dir": "./shared/presentation/component" }\n',
  "src/frontend/shared/presentation/component/badge/index.marko": BADGE,
  "src/tags/evil.marko": EVIL
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** A small project that respects every rule: a backend context, a frontend context, the context map and the routes. */
const project = {
  "src/backend/notes/di.ts": `import type { Container } from "@ingenioz-it/caits/di/Container";
import { NoteRepository } from "./domain/port/note-repository/NoteRepository.js";
import { InMemoryNoteRepository } from "./infra/note-repository/in-memory-note-repository.js";

export default (container: Container) => {
  container.setAlias(NoteRepository, InMemoryNoteRepository);

  container.inEnvironment("e2e", container => {
    container.setLazy(NoteRepository, () => new InMemoryNoteRepository());
  });
};
`,
  "src/backend/notes/domain/entity/Note.ts": `import { InvalidNoteError } from "#context/domain/error/InvalidNoteError.js";

export class Note {
  constructor(readonly text: string) {
    if (text === "") throw new InvalidNoteError();
  }
}
`,
  "src/backend/notes/domain/error/InvalidNoteError.ts": "export class InvalidNoteError extends Error {}\n",
  "src/backend/notes/domain/event/NoteAdded.ts": "export class NoteAdded {}\n",
  "src/backend/notes/domain/port/note-repository/NoteRepository.ts": `import { Token } from "@ingenioz-it/caits/Token";
import type { Note } from "#context/domain/entity/Note.js";

export interface NoteRepository { add(note: Note): Promise<void> }

export const NoteRepository = new Token<NoteRepository>();
`,
  "src/backend/notes/domain/port/note-repository/NoteRepository.contract.ts": "export function describeNoteRepositoryContract(): void {}\n",
  "src/backend/notes/infra/note-repository/in-memory-note-repository.ts": `import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";

export class InMemoryNoteRepository implements NoteRepository {
  async add(): Promise<void> {}
}
`,
  "src/backend/notes/infra/note-repository/in-memory-note-repository.infra.test.ts": `import { describeNoteRepositoryContract } from "#context/domain/port/note-repository/NoteRepository.contract.js";

describeNoteRepositoryContract();
`,
  "src/backend/notes/command/add-note/add-note.dto.ts": "export class AddNoteCommand {}\nexport class AddNoteOutput {}\n",
  "src/backend/notes/command/add-note/add-note.handler.ts": `import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";
import { AddNoteOutput } from "./add-note.dto.js";

export class AddNoteHandler {
  constructor(private readonly notes: NoteRepository) {}

  execute(): AddNoteOutput { return new AddNoteOutput(); }
}
`,
  "src/backend/notes/command/add-note/add-note.http.controller.ts": `import { Controller } from "@ingenioz-it/caits/messaging/Controller";
import { AddNoteCommand } from "./add-note.dto.js";

export class AddNoteHttpController extends Controller {
  toDto(): AddNoteCommand { return new AddNoteCommand(); }
}
`,
  "src/backend/notes/presentation/error-responses.ts": `import { problem } from "@ingenioz-it/caits/messaging/Controller";
import { answer } from "@ingenioz-it/caits/messaging/ErrorResponses";
import { InvalidNoteError } from "#context/domain/error/InvalidNoteError.js";
import { EmptyTextError } from "#shared/domain/error/EmptyTextError.js";

export default [
  answer(InvalidNoteError, error => problem(422, "invalid-note", "Invalid note", error.message)),
  answer(EmptyTextError, () => problem(422, "empty-text", "Empty text"))
];
`,
  "src/backend/shared/di.ts": "export default () => {};\n",
  "src/backend/shared/domain/error/EmptyTextError.ts": "export class EmptyTextError extends Error {}\n",
  "src/backend/shared/domain/event/UserJoined.ts": "export class UserJoined {}\n",
  "src/backend/shared/domain/event/NotePosted.ts": "export class NotePosted {}\n",
  "src/backend/notes/context-map.ts": `import { share, when } from "@ingenioz-it/caits/messaging/ContextMap";
import { AddNoteCommand } from "#context/command/add-note/add-note.dto.js";
import { NoteAdded } from "#context/domain/event/NoteAdded.js";
import { NotePosted } from "#shared/domain/event/NotePosted.js";
import { UserJoined } from "#shared/domain/event/UserJoined.js";

export default [when(UserJoined, () => [new AddNoteCommand()]), share(NoteAdded, () => [new NotePosted()])];
`,

  "src/frontend/notes/di.ts": `import type { Container } from "@ingenioz-it/caits/di/Container";
import { NotesGateway } from "./domain/port/notes-gateway/NotesGateway.js";
import { HttpNotesGateway } from "./infra/notes-gateway/http-notes-gateway.js";

export default (container: Container) => {
  container.setAlias(NotesGateway, HttpNotesGateway);
};
`,
  "src/frontend/notes/domain/port/notes-gateway/NotesGateway.ts": `import { Token } from "@ingenioz-it/caits/Token";

export interface NotesGateway { list(): Promise<string[]> }

export const NotesGateway = new Token<NotesGateway>();
`,
  "src/frontend/notes/domain/port/notes-gateway/NotesGateway.contract.ts": "export function describeNotesGatewayContract(): void {}\n",
  "src/frontend/notes/infra/notes-gateway/http-notes-gateway.ts": `import type { NotesGateway } from "#context/domain/port/notes-gateway/NotesGateway.js";

export class HttpNotesGateway implements NotesGateway {
  async list(): Promise<string[]> { return []; }
}
`,
  "src/frontend/notes/infra/notes-gateway/http-notes-gateway.infra.test.ts": `import { describeNotesGatewayContract } from "#context/domain/port/notes-gateway/NotesGateway.contract.js";

describeNotesGatewayContract();
`,
  "src/frontend/notes/event/NotesRequested.ts": `export class NotesRequested {
  readonly type = "notes.requested" as const;
}
`,
  "src/frontend/notes/query/list-notes/list-notes.dto.ts": "export class ListNotesQuery {}\n",
  "src/frontend/notes/query/list-notes/list-notes.handler.ts": `import type { NotesGateway } from "#context/domain/port/notes-gateway/NotesGateway.js";

export class ListNotesHandler {
  constructor(private readonly notes: NotesGateway) {}
}
`,
  "src/frontend/notes/presentation/NotesFrontend.ts": "export type NotesFrontend = { events: object };\n",
  "src/frontend/notes/event/NoteLabelChosen.ts": `export class NoteLabelChosen {
  readonly type = "notes.label-chosen" as const;
}
`,
  "src/frontend/notes/presentation/store/notesStore.ts": `import { ListNotesQuery } from "#context/query/list-notes/list-notes.dto.js";

export default { send: () => new ListNotesQuery() };
`,
  "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko": `import { frontendOf } from "@ingenioz-it/caits/di/frontend";
import { NotesRequested } from "#context/event/NotesRequested.js";
import "./NotesBlock.scss";

<button onClick() { frontendOf($global, "notes").events.publish(new NotesRequested()); }>Charger</button>
`,
  "src/frontend/notes/presentation/view/notes-block/NotesBlock.scss": ".notes-block { color: var(--ink); }\n",
  "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import NoteLabel from "#context/presentation/component/note-label/NoteLabel.marko";\n\n<NoteLabel label=input.label/>\n',
  "src/frontend/notes/presentation/component/note-label/NoteLabel.marko": `import { frontendOf } from "@ingenioz-it/caits/di/frontend";
import { NoteLabelChosen } from "#context/event/NoteLabelChosen.js";
import "./NoteLabel.scss";

export interface Input { label: string }

<button onClick() { frontendOf($global, "notes").events.publish(new NoteLabelChosen()); }><badge label=input.label/></button>
`,
  "src/frontend/notes/presentation/component/note-label/NoteLabel.scss": ".note-label { color: var(--ink); }\n",
  "src/frontend/shared/di.ts": "export default () => {};\n",
  "src/frontend/shared/event/LabelChosen.ts": 'export class LabelChosen {\n  readonly type = "shared.label-chosen" as const;\n}\n',
  "src/frontend/notes/context-map.ts": `import { share, when } from "@ingenioz-it/caits/messaging/FrontendContextMap";
import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";
import { NoteLabelChosen } from "#context/event/NoteLabelChosen.js";
import { NotesRequested } from "#context/event/NotesRequested.js";

export default [when(LabelChosen, () => [new NotesRequested()]), share(NoteLabelChosen, () => [new LabelChosen()])];
`,
  "src/frontend/shared/domain/value-object/Label.ts": "export class Label {\n  constructor(readonly text: string) {}\n}\n",
  "src/frontend/shared/domain/value-object/Label.domain.test.ts": 'import { Label } from "./Label.js";\n\ntest(() => new Label("a"));\n',
  "src/frontend/shared/domain/error/EmptyLabelError.ts": "export class EmptyLabelError extends Error {}\n",
  "src/frontend/shared/presentation/component/badge/index.marko": BADGE,
  "src/frontend/notes/presentation/view/notes-feed/notesFeed.ts": 'export const notesFeed = () => new Response("<rss/>", { headers: { "content-type": "application/rss+xml" } });\n',

  "src/routes/_frontend/style/app.scss": '@use "sass:math";\n@use "@fontsource-variable/geist";\n@use "theme";\n',
  "src/routes/_frontend/style/_theme.scss": ":root { --ink: #17153B; }\n",
  "src/routes/_frontend/style/_values.scss": "$narrow: 56rem;\n",
  "src/routes/_frontend/home-page.scss": '@use "values";\n\n.home-page { @media (max-width: values.$narrow) { display: grid; } }\n',
  "src/routes/_frontend/+layout.marko": 'import "./style/app.scss";\n\n<html><body><${input.content}/></body></html>\n',
  "src/routes/+404.marko": 'import Layout from "./_frontend/+layout.marko";\n\n<Layout><main><h1>Page not found</h1></main></Layout>\n',
  "src/routes/+500.marko": 'import Layout from "./_frontend/+layout.marko";\n\n<Layout><main><h1>Something went wrong</h1></main></Layout>\n',
  "src/routes/_frontend/+page.marko": `import NotesBlock from "#frontend/notes/presentation/view/notes-block/NotesBlock.marko";

<main><\${NotesBlock}/></main>
`,
  "src/routes/_frontend/`notes.xml`/+handler.ts": 'export { notesFeed as GET } from "#frontend/notes/presentation/view/notes-feed/notesFeed.js";\n',
  "src/routes/_backend/api/notes/+handler.ts": `import { controller } from "@ingenioz-it/caits/di/backend";
import { AddNoteHttpController } from "#backend/notes/command/add-note/add-note.http.controller.js";

export const POST = () => controller(AddNoteHttpController);
`
};

/** The imports of the context map of notes, in the frontend. */
const FRONTEND_MAP_IMPORTS = `import { share, when } from "@ingenioz-it/caits/messaging/FrontendContextMap";
import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";
import { NoteLabelChosen } from "#context/event/NoteLabelChosen.js";
import { NotesRequested } from "#context/event/NotesRequested.js";
`;
const BACKEND_MAP_IMPORTS = `import { react, share, when } from "@ingenioz-it/caits/messaging/ContextMap";
import { AddNoteCommand } from "#context/command/add-note/add-note.dto.js";
import { NoteAdded } from "#context/domain/event/NoteAdded.js";
import { NotePosted } from "#shared/domain/event/NotePosted.js";
import { UserJoined } from "#shared/domain/event/UserJoined.js";
`;

/**
 * The violations of the project with these files added or changed, with the packages of CAITS (quality/caits/imports.mjs) or others.
 * @param {Partial<Record<string, string>>} [files]
 * @param {Packages} [packages]
 */
const checkWith = (files = {}, packages = allowed) => checkArchitecture(ROOT, Object.entries(/** @type {Record<string, string>} */ ({ ...project, ...files })).map(([path, text]) => ({ path, text })), rules, packages).violations;
/** The violations of the project with these files added or changed, as [rule, file]. @type {(files?: Partial<Record<string, string>>, packages?: Packages) => string[][]} */
const violationsWith = (files, packages) => checkWith(files, packages).map(({ rule, file }) => [rule, file]);
/** The rule and the message of each violation of the project with these files. @type {(files?: Partial<Record<string, string>>) => string[][]} */
const messagesWith = files => checkWith(files).map(({ rule, message }) => [rule, message]);

const handler = "src/backend/notes/command/add-note/add-note.handler.ts";
const entity = "src/backend/notes/domain/entity/Note.ts";
const store = "src/frontend/notes/presentation/store/notesStore.ts";
const contextMap = "src/backend/notes/context-map.ts";
const backendRoute = "src/routes/_backend/api/notes/+handler.ts";
const controller = "src/backend/notes/command/add-note/add-note.http.controller.ts";
const backendAdapter = "src/backend/notes/infra/note-repository/in-memory-note-repository.ts";
const frontendAdapter = "src/frontend/notes/infra/notes-gateway/http-notes-gateway.ts";
const frontendHandler = "src/frontend/notes/query/list-notes/list-notes.handler.ts";
/** NotesLoaded, a result of the use case list-notes: its handler publishes it. */
const RESULT = {
  "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  readonly type = "notes.loaded" as const;\n  readonly count: number = 0;\n}\n',
  [frontendHandler]: `import { NotesLoaded } from "#context/event/NotesLoaded.js";\n${project[frontendHandler]}`
};
/** The imports of a di.ts of the backend that defines the key ReportError of the kernel. */
const REPORT_ERROR = 'import type { Container } from "@ingenioz-it/caits/di/Container";\nimport { ReportError } from "@ingenioz-it/caits/messaging/ReportError";\n';
/** The import of the SocketController of the kernel. */
const SOCKET = 'import { SocketController } from "@ingenioz-it/caits/messaging/SocketController";\n';

/**
 * For each rule: what breaks it, and the files that do so. The project then breaks this rule in the first of these files, and no other
 * rule, unless `expected` lists all the violations.
 */
const cases = [
  { rule: "container-built-by-kernel", breaks: "a handler makes a Container", files: { [handler]: "import type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { new Container(); return new AddNoteOutput(); } }\n" } },
  { rule: "controllers-built-by-kernel", breaks: "a route makes its controller", files: { [backendRoute]: "export const POST = () => new AddNoteHttpController();\n" } },

  { rule: "domain-shape", breaks: "a file of the domain is in no folder of a kind", files: { "src/backend/notes/domain/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  { rule: "domain-file-exports-one-name", breaks: "an entity exports a constant too", files: { [entity]: "export class Note {}\nexport const MAX_LENGTH = 280;\n" } },
  { rule: "entity-is-class", breaks: "a value object is a type", files: { "src/backend/notes/domain/value-object/Text.ts": "export type Text = string;\n" } },
  { rule: "error-extends-error", breaks: "an error does not extend Error", files: { "src/backend/notes/domain/error/EmptyNoteError.ts": "export class EmptyNoteError {}\n" } },
  {
    rule: "port-folder-named-after-port", breaks: "a port is in a folder of another name",
    files: {
      "src/backend/notes/domain/port/time/Clock.ts": "export interface Clock { now(): Date }\n",
      "src/backend/notes/domain/port/time/Clock.contract.ts": "export function describeClockContract(): void {}\n",
      "src/backend/notes/infra/time/system-time.infra.test.ts": 'import { describeClockContract } from "#context/domain/port/time/Clock.contract.js";\n'
    },
    expected: [
      ["port-folder-named-after-port", "src/backend/notes/domain/port/time/Clock.ts"],
      ["port-folder-named-after-port", "src/backend/notes/domain/port/time/Clock.contract.ts"]
    ]
  },
  { rule: "port-has-contract", breaks: "a port has no contract", files: { "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n" } },
  { rule: "contract-next-to-port", breaks: "a contract is out of the domain", files: { "test/support/Clock.contract.ts": "export function describeClockContract(): void {}\n" } },
  {
    rule: "contract-runs-in-adapter-test", breaks: "no test of an adapter runs a contract",
    files: {
      "src/backend/notes/domain/port/clock/Clock.contract.ts": "export function describeClockContract(): void {}\n",
      "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n"
    }
  },
  { rule: "domain-imports-only-listed-packages", breaks: "an entity imports a package that the domain does not list", files: { [entity]: 'import { v4 } from "uuid";\n\nexport class Note { readonly id = v4(); }\n' } },
  {
    rule: "application-imports-only-listed-packages", breaks: "a handler imports a Node API that the application does not list",
    files: { [handler]: 'import { randomUUID } from "node:crypto";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { randomUUID(); return new AddNoteOutput(); } }\n' }
  },
  {
    rule: "presentation-imports-only-listed-packages", breaks: "a controller imports a package that the list of the presentation does not hold",
    packages: { ...allowed, presentation: ["@ingenioz-it/caits/*"] },
    files: { [controller]: `import { format } from "date-fns";\n${project[controller]}` }
  },
  {
    rule: "infra-imports-only-listed-packages", breaks: "an adapter imports a Node API that the list of the infra does not hold",
    packages: { ...allowed, infra: [] },
    files: { [backendAdapter]: `import "node:fs";\n${project[backendAdapter]}` }
  },
  {
    rule: "di-imports-only-listed-packages", breaks: "a di.ts imports a package that the list of di.ts does not hold",
    packages: { ...allowed, di: ["@ingenioz-it/caits/di/Container"] },
    files: { "src/backend/notes/di.ts": `import "node:path";\n${project["src/backend/notes/di.ts"]}` }
  },
  {
    rule: "context-map-imports-only-listed-packages", breaks: "a context map imports a package that the list of the context maps does not hold",
    packages: { ...allowed, contextMap: ["@ingenioz-it/caits/messaging/ContextMap", "@ingenioz-it/caits/messaging/FrontendContextMap"] },
    files: { [contextMap]: `import "lodash";\n${project[contextMap]}` }
  },
  { rule: "entity-without-port", breaks: "an entity imports a port", files: { [entity]: 'import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class Note { repository?: NoteRepository; }\n' } },

  { rule: "backend-use-case-shape", breaks: "a use case holds a helper", files: { "src/backend/notes/command/add-note/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  { rule: "frontend-use-case-shape", breaks: "a use case of the frontend has a controller", files: { "src/frontend/notes/query/list-notes/list-notes.http.controller.ts": "export class ListNotesHttpController {}\n" } },
  {
    rule: "use-cases-isolated", breaks: "a controller sends the DTO of another use case",
    files: { "src/backend/notes/query/list-notes/list-notes.http.controller.ts": 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\nimport { AddNoteCommand } from "#context/command/add-note/add-note.dto.js";\n\nexport class ListNotesHttpController extends Controller { toDto() { return new AddNoteCommand(); } }\n' }
  },
  { rule: "handler-answers-output", breaks: "a handler answers with what is not a DTO", files: { [handler]: "export class AddNoteHandler { execute(): void {} }\n" } },
  { rule: "controller-extends-controller", breaks: "a controller does not extend the Controller of the kernel", files: { [controller]: "export class AddNoteHttpController {}\n" } },
  {
    rule: "controllers-read-the-request-of-caits", breaks: "a controller reads the Request of the web",
    files: { [controller]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteHttpController extends Controller { toDto(request: Request) {} }\n' }
  },
  { rule: "handlers-and-controllers-immutable", breaks: "a handler keeps what it counts", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler {\n  private count = 0;\n\n  execute(): AddNoteOutput { return new AddNoteOutput(); }\n}\n' } },
  {
    rule: "use-case-test-drives-scenario", breaks: "a test of a use case sends its DTO without the scenario",
    files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'test("adds a note", ({ app }) => app.send(new AddNoteCommand()));\n' }
  },
  { rule: "frontend-event-shape", breaks: "the events hold a folder", files: { "src/frontend/notes/event/loaded/NotesLoaded.ts": 'export class NotesLoaded { readonly type = "notes.loaded" as const; }\n' } },
  {
    rule: "event-file-exports-its-event", breaks: "an event file exports a constant too",
    files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded { readonly type = "notes.loaded" as const; }\nexport const LIMIT = 10;\n' }
  },
  { rule: "event-type-names-context", breaks: "the type of an event is not its name", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded { readonly type = "notes.load" as const; }\n' } },
  {
    rule: "messages-carry-only-data", breaks: "an event keeps an object of the domain",
    files: { "src/frontend/notes/event/NotesLoaded.ts": 'import type { Label } from "#frontend-shared/domain/value-object/Label.js";\n\nexport class NotesLoaded {\n  readonly type = "notes.loaded" as const;\n\n  constructor(readonly label: Label) {}\n}\n' }
  },

  { rule: "frontend-presentation-shape", breaks: "the presentation holds a helper out of a view", files: { "src/frontend/notes/presentation/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  { rule: "zod-where-data-comes-in", breaks: "the di.ts of the backend imports zod", files: { "src/backend/notes/di.ts": `import { z } from "zod";\n${project["src/backend/notes/di.ts"]}` } },
  { rule: "marko-in-frontend-presentation", breaks: "an adapter of the frontend imports Marko", files: { [frontendAdapter]: `import "marko";\n${project[frontendAdapter]}` } },
  {
    rule: "dtos-sent-by-store", breaks: "a file of a view imports an input DTO",
    files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'import { ListNotesQuery } from "#context/query/list-notes/list-notes.dto.js";\n\nexport const query = () => new ListNotesQuery();\n' }
  },
  { rule: "events-built-with-new", breaks: "a view makes an event as an object", files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'export const requested = { type: "notes.requested" };\n' } },
  {
    rule: "views-take-own-frontend", breaks: "a view takes the frontend of another context",
    files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko": '<button onClick() { frontendOf($global, "alerts"); }>Charger</button>\n' }
  },
  {
    rule: "components-import-no-view", breaks: "a component imports a view",
    files: { "src/frontend/notes/presentation/component/note-label/NoteLabel.marko": 'import "#context/presentation/view/notes-block/NotesBlock.marko";\n\n<p>Notes</p>\n' }
  },
  {
    rule: "views-import-no-view", breaks: "a view imports another view",
    files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import NotesBlock from "#context/presentation/view/notes-block/NotesBlock.marko";\n\n<NotesBlock/>\n' }
  },

  { rule: "backend-infra-shape", breaks: "an adapter is not named after its port", files: { "src/backend/notes/infra/note-repository/memory.ts": 'import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class Memory implements NoteRepository {}\n' } },
  { rule: "infra-folder-implements-port", breaks: "a folder of the infra has no port", files: { "src/backend/notes/infra/clock/system-clock.ts": "export class SystemClock implements Clock {}\n" } },
  { rule: "adapter-implements-port", breaks: "an adapter does not implement its port", files: { "src/backend/notes/infra/note-repository/file-note-repository.ts": "export class FileNoteRepository {}\n" } },
  { rule: "adapter-test-runs-contract", breaks: "the test of an adapter does not run the contract", files: { "src/backend/notes/infra/note-repository/file-note-repository.infra.test.ts": "test();\n" } },

  { rule: "di-defines-entries", breaks: "a di.ts of the backend exports a list", files: { "src/backend/notes/di.ts": "export default [];\n" } },
  { rule: "di-defines-own-keys", breaks: "the di.ts of a context defines a key of the kernel", files: { "src/backend/notes/di.ts": `${REPORT_ERROR}\nexport default (container: Container) => {\n  container.setValue(ReportError, () => {});\n};\n` } },
  { rule: "di-read-by-kernel", breaks: "a handler imports the di.ts", files: { [handler]: 'import "#context/di.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' } },

  { rule: "sides-hold-contexts", breaks: "src/backend holds a helper", files: { "src/backend/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  { rule: "context-content", breaks: "a context holds a helper out of its layers", files: { "src/backend/notes/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  {
    rule: "context-map-translates-shared", breaks: "a context map imports a handler",
    files: { "src/frontend/notes/context-map.ts": 'import "#context/query/list-notes/list-notes.handler.js";\n\nexport default [];\n' }
  },
  {
    rule: "context-map-holds-lines", breaks: "a context map exports its lines under a name",
    files: { "src/frontend/notes/context-map.ts": 'import { when } from "@ingenioz-it/caits/messaging/FrontendContextMap";\nimport { LabelChosen } from "#frontend-shared/event/LabelChosen.js";\nimport { NotesRequested } from "#context/event/NotesRequested.js";\n\nexport const lines = [when(LabelChosen, () => [new NotesRequested()])];\n' }
  },
  {
    rule: "context-map-line-direction", breaks: "a line hears an event of its own context",
    files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}\nexport default [when(NoteLabelChosen, () => [new NotesRequested()]), share(NoteLabelChosen, () => [new LabelChosen()])];\n` }
  },
  {
    rule: "context-maps-without-cycle", breaks: "a context hears an event of shared as the event that it shares as this event",
    files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}\nexport default [when(LabelChosen, () => [new NoteLabelChosen()]), share(NoteLabelChosen, () => [new LabelChosen()])];\n` }
  },
  {
    rule: "shared-events-in-map", breaks: "a view publishes an event of shared",
    files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko": 'import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";\n\n<button onClick() { frontendOf($global, "notes").events.publish(new LabelChosen()); }>Choisir</button>\n' }
  },
  { rule: "shared-hears-no-context", breaks: "the context shared has a context map", files: { "src/frontend/shared/context-map.ts": "export default [];\n" } },
  {
    rule: "context-has-di", breaks: "a context has no di.ts",
    files: { "src/backend/alerts/domain/event/AlertRaised.ts": "export class AlertRaised {}\n" },
    expected: [["context-has-di", "src/backend/alerts"]]
  },
  {
    rule: "shared-components-are-tags", breaks: "a component of the context shared has no index.marko",
    files: { "src/frontend/shared/presentation/component/chip/Chip.marko": "<span>Chip</span>\n" },
    expected: [["shared-components-are-tags", "src/frontend/shared/presentation/component/chip"]]
  },
  {
    rule: "shared-components-placed-by-tag", breaks: "a context imports the file of a component of shared",
    files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import Badge from "#frontend-shared/presentation/component/badge/index.marko";\n\n<Badge label=input.label/>\n' }
  },
  { rule: "imports-by-shortcut", breaks: "a handler imports by going up folders", files: { [handler]: 'import "../../domain/entity/Note.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' } },
  { rule: "contexts-isolated", breaks: "a context imports another context", files: { [handler]: 'import "#backend/alerts/domain/event/AlertRaised.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' } },
  { rule: "test-names-its-layer", breaks: "the test of a view does not say its layer", files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.test.ts": "test();\n" } },
  { rule: "tests-in-one-context", breaks: "the test of a use case imports another context", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'import { RaiseCommand } from "#backend/alerts/command/raise/raise.dto.js";\n\ntest(({ app }) => applicationScenario(app).givenTheDto(new RaiseCommand()));\n' } },
  { rule: "sides-apart", breaks: "the frontend imports the backend", files: { [store]: 'import { AddNoteCommand } from "#backend/notes/command/add-note/add-note.dto.js";\n\nexport default { send: () => new AddNoteCommand() };\n' } },
  { rule: "domain-imports-no-application", breaks: "the domain imports an input DTO", files: { [entity]: 'import { AddNoteCommand } from "#context/command/add-note/add-note.dto.js";\n\nexport class Note { command?: AddNoteCommand; }\n' } },
  { rule: "domain-imports-no-presentation", breaks: "the domain imports a controller", files: { [entity]: 'import "#context/command/add-note/add-note.http.controller.js";\n\nexport class Note {}\n' } },
  { rule: "domain-imports-no-infra", breaks: "the domain imports an adapter", files: { [entity]: 'import "#context/infra/note-repository/in-memory-note-repository.js";\n\nexport class Note {}\n' } },
  { rule: "application-imports-no-presentation", breaks: "a handler imports its controller", files: { [handler]: 'import "./add-note.http.controller.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' } },
  { rule: "application-imports-no-infra", breaks: "a handler imports an adapter", files: { [handler]: 'import "#context/infra/note-repository/in-memory-note-repository.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' } },
  {
    rule: "presentation-imports-only-events-of-domain", breaks: "the store of the frontend imports a value object",
    files: { [store]: `import type { Label } from "#frontend-shared/domain/value-object/Label.js";\n${project[store]}` }
  },
  {
    rule: "presentation-imports-the-events-it-publishes", breaks: "a presenter reads an event that a handler publishes",
    files: { "src/frontend/notes/presentation/view/notes-block/presentNotesBlock.ts": 'import type { NotesLoaded } from "#context/event/NotesLoaded.js";\n\nexport const countOf = (loaded: NotesLoaded) => loaded.count;\n', ...RESULT }
  },
  { rule: "presentation-imports-no-infra", breaks: "a controller imports an adapter", files: { [controller]: `import "#context/infra/note-repository/in-memory-note-repository.js";\n${project[controller]}` } },
  {
    rule: "infra-imports-no-presentation", breaks: "an adapter of the frontend imports a view",
    files: { [frontendAdapter]: `import "#context/presentation/view/notes-block/NotesBlock.marko";\n${project[frontendAdapter]}` }
  },
  {
    rule: "infra-imports-no-application", breaks: "an adapter of the backend imports an input DTO",
    files: { [backendAdapter]: `import "#context/command/add-note/add-note.dto.js";\n${project[backendAdapter]}` }
  },
  { rule: "di-imports-no-application", breaks: "a di.ts imports a handler", files: { "src/backend/notes/di.ts": `import "./command/add-note/add-note.handler.js";\n${project["src/backend/notes/di.ts"]}` } },
  { rule: "di-imports-no-presentation", breaks: "a di.ts imports a controller", files: { "src/backend/notes/di.ts": `import "./command/add-note/add-note.http.controller.js";\n${project["src/backend/notes/di.ts"]}` } },
  { rule: "context-map-read-by-kernel", breaks: "a view imports the context map", files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import "#context/context-map.js";\n\n<p>Notes</p>\n' } },
  { rule: "contexts-without-routes", breaks: "a handler imports a route", files: { [handler]: 'import "/src/routes/_backend/api/notes/+handler.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' } },

  { rule: "routes-folders", breaks: "a route is out of _frontend and _backend", files: { "src/routes/api/+handler.ts": "export const GET = () => null;\n" } },
  { rule: "frontend-routes-content", breaks: "the frontend routes hold a helper out of component/", files: { "src/routes/_frontend/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  { rule: "backend-routes-content", breaks: "the backend routes hold a helper", files: { "src/routes/_backend/api/notes/helpers.ts": "export const trim = (text: string) => text.trim();\n" } },
  {
    rule: "routes-on-their-side", breaks: "a frontend route imports the backend",
    files: { "src/routes/_frontend/component/Notes.marko": 'import "#backend/notes/command/add-note/add-note.http.controller.js";\n\n<p>Notes</p>\n' }
  },
  { rule: "routes-through-presentation", breaks: "a route imports an input DTO", files: { [backendRoute]: 'import "#backend/notes/command/add-note/add-note.dto.js";\n' } },
  { rule: "routes-take-no-frontend", breaks: "a page takes a frontend", files: { "src/routes/_frontend/+page.marko": '<button onClick() { frontendOf($global, "notes"); }>Charger</button>\n' } },

  {
    rule: "production-imports-no-test-support", breaks: "an adapter imports the test support of the kernel",
    files: { [backendAdapter]: `import "@ingenioz-it/caits/testing/backend/infra";\n${project[backendAdapter]}` }
  },
  {
    rule: "production-imports-only-src", breaks: "a handler imports a file of test/",
    files: { [handler]: 'import "../../../../../test/support/notes.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' },
    expected: [["imports-by-shortcut", handler], ["production-imports-only-src", handler]]
  },

  { rule: "exceptions-in-quality", breaks: "a comment turns off a rule of ESLint", files: { [handler]: "// eslint-disable-next-line @typescript-eslint/no-explicit-any\nimport type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n" } }
];


describe("the architecture rules", () => {
  test("a small project of each kind of file breaks no rule", () => {
    expect(violationsWith()).toEqual([]);
  });

  test.for(cases)("$rule: $breaks", ({ rule, files, packages, expected = [[rule, Object.keys(files)[0]]] }) => {
    expect(violationsWith(files, packages)).toEqual(expected);
  });

  test("each rule has a case that breaks it", () => {
    expect(cases.map(({ rule }) => rule)).toEqual(rules.map(({ name }) => name));
  });
});

/**
 * Each message of each rule, one per branch: the rule, the branch, the files that take it, and what the rule says, as [file, line, message].
 * The line is undefined when the rule points at no construct. The packages are those of CAITS, unless the branch gives others.
 */
const messages = [
  { rule: "container-built-by-kernel", branch: "in a context", files: { [handler]: "import type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler {\n  container = new Container();\n  execute(): AddNoteOutput { return new AddNoteOutput(); }\n}\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 3, "This file builds a Container, but only CAITS builds the containers, from the di.ts of each context. Remove `new Container(…)`, and give what it holds in src/backend/notes/di.ts."]
    ] },
  { rule: "container-built-by-kernel", branch: "out of a context", files: { [backendRoute]: `${project[backendRoute]}export const container = new Container();\n` }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 5, "This file builds a Container, but only CAITS builds the containers, from the di.ts of each context. Remove `new Container(…)`, and give what it holds in the di.ts of the context that uses it."]
    ] },
  { rule: "controllers-built-by-kernel", branch: "in a route", files: { [backendRoute]: "export const POST = () => new AddNoteHttpController();\n" }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 1, "This file builds AddNoteHttpController with `new`, but only CAITS builds a controller, with its dependencies. Ask CAITS for it with `controller(AddNoteHttpController)`, from @ingenioz-it/caits/di/backend."]
    ] },
  { rule: "controllers-built-by-kernel", branch: "elsewhere", files: { "test/support/notes.ts": "export const make = () => new AddNoteHttpController();\n" }, expected: [
      ["test/support/notes.ts", 1, "This file builds AddNoteHttpController with `new`, but only CAITS builds a controller, with its dependencies. Send the request through the router instead."]
    ] },
  { rule: "controllers-built-by-kernel", branch: "the AbortController of the platform", files: { "src/backend/notes/infra/clock/http-clock.ts": "export const abort = new AbortController();\n" }, expected: [] },

  { rule: "domain-shape", branch: "at the root of the domain", files: { "src/backend/notes/domain/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/backend/notes/domain/helpers.ts", undefined, "helpers.ts is at the root of the domain, but the domain holds only entity/, value-object/, error/, event/ and port/. Move its code into an entity or a value object, or move the file to the folder of its kind."]
    ] },
  { rule: "domain-shape", branch: "in an unknown folder", files: { "src/backend/notes/domain/service/Notes.ts": "export class Notes {}\n" }, expected: [
      ["src/backend/notes/domain/service/Notes.ts", undefined, "Notes.ts is in domain/service/, but the domain holds only entity/, value-object/, error/, event/ and port/. Move its code into an entity or a value object, or move the file to the folder of its kind."]
    ] },
  { rule: "domain-shape", branch: "a port without its folder", files: { "src/backend/notes/domain/port/Clock.ts": "export interface Clock { now(): Date }\n" }, expected: [
      ["src/backend/notes/domain/port/Clock.ts", undefined, "Clock.ts is in port/, but a port lives in a folder of its own, port/{port}/{Port}.ts. Move it to src/backend/notes/domain/port/clock/Clock.ts."]
    ] },
  { rule: "domain-shape", branch: "a test of an error", files: { "src/backend/notes/domain/error/InvalidNoteError.domain.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/domain/error/InvalidNoteError.domain.test.ts", undefined, "InvalidNoteError.domain.test.ts is a test in error/, but in the domain only the entities and the value objects have a test. Test it through the application test of a use case."]
    ] },
  { rule: "domain-shape", branch: "a test of a port", files: { "src/backend/notes/domain/port/note-repository/NoteRepository.domain.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/domain/port/note-repository/NoteRepository.domain.test.ts", undefined, "NoteRepository.domain.test.ts is a test in port/, but in the domain only the entities and the value objects have a test. Test it through the application test of a use case, or through the contract of the port."]
    ] },
  { rule: "domain-shape", branch: "an error in a file of another name than its class", files: { "src/backend/notes/domain/error/EmptyNote.ts": "export class EmptyNoteError extends Error {}\n" }, expected: [] },
  { rule: "domain-shape", branch: "an entity whose name is not in PascalCase", files: { "src/backend/notes/domain/entity/note-item.ts": "export class NoteItem {}\n" }, expected: [
      ["src/backend/notes/domain/entity/note-item.ts", undefined, "note-item.ts is in entity/, but the file of an entity is in PascalCase: entity/{Entity}.ts. Rename it NoteItem.ts."]
    ] },
  { rule: "domain-shape", branch: "an entity in a folder of its own", files: { "src/backend/notes/domain/entity/parts/Part.ts": "export class Part {}\n" }, expected: [
      ["src/backend/notes/domain/entity/parts/Part.ts", undefined, "Part.ts is in entity/parts/, but its place is entity/. Move it to src/backend/notes/domain/entity/Part.ts."]
    ] },
  { rule: "domain-shape", branch: "a port whose name is not the name of its folder", files: { "src/backend/notes/domain/port/note-repository/repository.ts": "export interface Repository {}\n" }, expected: [
      ["src/backend/notes/domain/port/note-repository/repository.ts", undefined, "repository.ts is in port/note-repository/, but a port is port/{port}/{Port}.ts, beside its contract {Port}.contract.ts. Rename it NoteRepository.ts."]
    ] },
  { rule: "domain-file-exports-one-name", branch: "several names", files: { [entity]: "export class Note {}\nexport const MAX_LENGTH = 280;\n" }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 2, "Note.ts exports 2 names (Note, MAX_LENGTH), but a domain file exports one name. Move MAX_LENGTH into Note as a static member, or to a file of its own."]
    ] },
  {
    rule: "domain-file-exports-one-name", branch: "a port, which shares its name with its token",
    files: { "src/backend/notes/domain/port/note-repository/NoteRepository.ts": `${project["src/backend/notes/domain/port/note-repository/NoteRepository.ts"]}export const LIMIT = 3;\n` }, expected: [
      ["src/backend/notes/domain/port/note-repository/NoteRepository.ts", 7, "NoteRepository.ts exports 2 names (NoteRepository, LIMIT), but a domain file exports one name, which the port and its token share. Move LIMIT into NoteRepository as a static member, or to a file of its own."]
    ]
  },
  { rule: "domain-file-exports-one-name", branch: "an export without a name", files: { [entity]: "export default class Note {}\n" }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "Note.ts has an export without a name (export default), but a domain file exports one name. Export its declaration with its name: `export class …`."]
    ] },
  { rule: "domain-file-exports-one-name", branch: "a name of a list", files: { [entity]: "class Note {}\nexport { Note };\n" }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 2, "Note.ts exports Note from a list, `export { … }`, but a domain file exports its one name where it declares it. Write `export` before the declaration of Note."]
    ] },
  { rule: "domain-file-exports-one-name", branch: "no export", files: { [entity]: "class Note {}\n" }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", undefined, "Note.ts exports nothing, but a domain file exports one name. Write `export` before its declaration."]
    ] },
  { rule: "entity-is-class", branch: "exported as something else", files: { "src/backend/notes/domain/value-object/Text.ts": "export type Text = string;\n" }, expected: [
      ["src/backend/notes/domain/value-object/Text.ts", 1, "Text.ts exports Text as a type, but a value object is an exported class, which holds the business rules of its values. Make it a class, `export class …`, and put the rules of its values in it."]
    ] },
  { rule: "entity-is-class", branch: "a class of another name than its file", files: { [entity]: "export class Memo {}\n" }, expected: [] },
  { rule: "entity-is-class", branch: "no exported class", files: { [entity]: "export const note = 1;\n" }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "Note.ts exports note as a constant, but an entity is an exported class, which holds the business rules of its values. Make it a class, `export class …`, and put the rules of its values in it."]
    ] },
  { rule: "error-extends-error", branch: "a class that extends nothing", files: { "src/backend/notes/domain/error/EmptyNoteError.ts": "export class EmptyNoteError {}\n" }, expected: [
      ["src/backend/notes/domain/error/EmptyNoteError.ts", 1, "EmptyNoteError extends nothing, but a domain error is an exported class that extends Error. Write `export class EmptyNoteError extends Error`."]
    ] },
  { rule: "error-extends-error", branch: "a class that is not exported", files: { "src/backend/notes/domain/error/EmptyNoteError.ts": "class EmptyNoteError extends Error {}\n" }, expected: [
      ["src/backend/notes/domain/error/EmptyNoteError.ts", 1, "EmptyNoteError is not exported, but a domain error is an exported class that extends Error. Write `export class EmptyNoteError extends Error`."]
    ] },
  { rule: "error-extends-error", branch: "an error of another name than its file", files: { "src/backend/notes/domain/error/EmptyNote.ts": "export class BlankNoteError extends Error {}\n" }, expected: [] },
  { rule: "error-extends-error", branch: "an error whose name does not end with Error", files: { "src/backend/notes/domain/error/InvalidNoteId.ts": "export class InvalidNoteId extends Error {}\n" }, expected: [] },
  {
    rule: "port-folder-named-after-port", branch: "a port and its contract, with their adapters",
    files: {
      "src/backend/notes/domain/port/time/Clock.ts": "export interface Clock { now(): Date }\n",
      "src/backend/notes/domain/port/time/Clock.contract.ts": "export function describeClockContract(): void {}\n",
      "src/backend/notes/infra/time/system-time.infra.test.ts": 'import { describeClockContract } from "#context/domain/port/time/Clock.contract.js";\n'
    },
    expected: [
      ["src/backend/notes/domain/port/time/Clock.ts", undefined, "The port Clock is in port/time/, but the folder of a port is its name in kebab-case, port/clock/. Move it to src/backend/notes/domain/port/clock/Clock.ts, and its adapters from src/backend/notes/infra/time/ to src/backend/notes/infra/clock/."],
      ["src/backend/notes/domain/port/time/Clock.contract.ts", undefined, "The contract of the port Clock is in port/time/, but the folder of a port is its name in kebab-case, port/clock/. Move it to src/backend/notes/domain/port/clock/Clock.contract.ts, and its adapters from src/backend/notes/infra/time/ to src/backend/notes/infra/clock/."]
    ]
  },
  {
    rule: "port-folder-named-after-port", branch: "a port without adapters",
    files: { "src/backend/notes/domain/port/time/Clock.ts": "export interface Clock { now(): Date }\n", "src/backend/notes/domain/port/time/Clock.contract.ts": "export function describeClockContract(): void {}\n" },
    expected: [
      ["src/backend/notes/domain/port/time/Clock.ts", undefined, "The port Clock is in port/time/, but the folder of a port is its name in kebab-case, port/clock/. Move it to src/backend/notes/domain/port/clock/Clock.ts."],
      ["src/backend/notes/domain/port/time/Clock.contract.ts", undefined, "The contract of the port Clock is in port/time/, but the folder of a port is its name in kebab-case, port/clock/. Move it to src/backend/notes/domain/port/clock/Clock.contract.ts."]
    ]
  },
  {
    rule: "port-has-contract", branch: "a port whose adapters have tests",
    files: {
      "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n",
      "src/backend/notes/infra/clock/system-clock.ts": "export class SystemClock implements Clock { now() { return new Date(); } }\n",
      "src/backend/notes/infra/clock/system-clock.infra.test.ts": "test();\n"
    },
    expected: [
      ["src/backend/notes/domain/port/clock/Clock.ts", undefined, "The port Clock has no contract, so nothing says what each of its adapters must do. Write src/backend/notes/domain/port/clock/Clock.contract.ts, and run it in the test of each adapter in src/backend/notes/infra/clock/ (system-clock.infra.test.ts)."]
    ]
  },
  { rule: "port-has-contract", branch: "a port without adapters", files: { "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n" }, expected: [
      ["src/backend/notes/domain/port/clock/Clock.ts", undefined, "The port Clock has no contract, so nothing says what each of its adapters must do. Write src/backend/notes/domain/port/clock/Clock.contract.ts, and run it in the test of each adapter in src/backend/notes/infra/clock/."]
    ] },
  { rule: "contract-next-to-port", branch: "a port of its name", files: { "test/support/NoteRepository.contract.ts": "export function describeNoteRepositoryContract(): void {}\n" }, expected: [
      ["test/support/NoteRepository.contract.ts", undefined, "NoteRepository.contract.ts is the contract of NoteRepository, but it is not next to its port. Move it to src/backend/notes/domain/port/note-repository/NoteRepository.contract.ts, beside src/backend/notes/domain/port/note-repository/NoteRepository.ts."]
    ] },
  {
    rule: "contract-next-to-port", branch: "a port of its name in two contexts",
    files: {
      "test/support/Clock.contract.ts": "export function describeClockContract(): void {}\n",
      "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n",
      "src/frontend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n"
    },
    expected: [
      ["test/support/Clock.contract.ts", undefined, "Clock.contract.ts is the contract of Clock, but it is not next to its port. Move it next to the port that it describes: src/backend/notes/domain/port/clock/Clock.contract.ts, or src/frontend/notes/domain/port/clock/Clock.contract.ts."]
    ]
  },
  { rule: "contract-next-to-port", branch: "no port of its name", files: { "test/support/Clock.contract.ts": "export function describeClockContract(): void {}\n" }, expected: [
      ["test/support/Clock.contract.ts", undefined, "Clock.contract.ts is a contract, but no port Clock exists: a contract lives in domain/port/clock/, beside the port that it describes. Write the port Clock in the domain/port/clock/ of its context, and move the contract beside it."]
    ] },
  {
    rule: "contract-runs-in-adapter-test", branch: "adapters with tests",
    files: {
      "src/backend/notes/domain/port/clock/Clock.contract.ts": "export function describeClockContract(): void {}\n",
      "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n",
      "src/backend/notes/infra/clock/system-clock.ts": "export class SystemClock implements Clock { now() { return new Date(); } }\n",
      "src/backend/notes/infra/clock/system-clock.infra.test.ts": "test();\n"
    },
    expected: [
      ["src/backend/notes/domain/port/clock/Clock.contract.ts", undefined, "No test runs the contract of Clock, so it checks nothing. Call describeClockContract in the test of each adapter in src/backend/notes/infra/clock/ (system-clock.infra.test.ts)."]
    ]
  },
  {
    rule: "contract-runs-in-adapter-test", branch: "adapters without tests",
    files: {
      "src/backend/notes/domain/port/clock/Clock.contract.ts": "export function describeClockContract(): void {}\n",
      "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n",
      "src/backend/notes/infra/clock/system-clock.ts": "export class SystemClock implements Clock { now() { return new Date(); } }\n"
    },
    expected: [
      ["src/backend/notes/domain/port/clock/Clock.contract.ts", undefined, "No test runs the contract of Clock, so it checks nothing. Call describeClockContract in the test of each adapter in src/backend/notes/infra/clock/ (system-clock.ts)."]
    ]
  },
  {
    rule: "contract-runs-in-adapter-test", branch: "no adapter",
    files: { "src/backend/notes/domain/port/clock/Clock.contract.ts": "export const contract = 1;\n", "src/backend/notes/domain/port/clock/Clock.ts": "export interface Clock { now(): Date }\n" },
    expected: [
      ["src/backend/notes/domain/port/clock/Clock.contract.ts", undefined, "No test runs the contract of Clock, so it checks nothing. Write an adapter of Clock in src/backend/notes/infra/clock/, with a test that calls the function that the contract exports."]
    ]
  },
  { rule: "domain-imports-only-listed-packages", branch: "a package", files: { [entity]: 'import { v4 } from "uuid";\n\nexport class Note { readonly id = v4(); }\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer imports uuid, a package that quality/imports.mjs does not list for the domain. Declare what it needs as a port in src/backend/notes/domain/port/, and implement it in the infra; or, to use uuid in the domain anyway, add it to the domain in quality/imports.mjs."]
    ] },
  { rule: "domain-imports-only-listed-packages", branch: "a Node API", files: { [entity]: 'import { randomUUID } from "node:crypto";\n\nexport class Note { readonly id = randomUUID(); }\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer imports node:crypto, a Node API that quality/imports.mjs does not list for the domain. Declare what it needs as a port in src/backend/notes/domain/port/, and implement it in the infra; or, to use node:crypto in the domain anyway, add it to the domain in quality/imports.mjs."]
    ] },
  { rule: "domain-imports-only-listed-packages", branch: "a bus of the kernel", files: { [entity]: 'import "@ingenioz-it/caits/messaging/FrontendEventBus";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer imports @ingenioz-it/caits/messaging/FrontendEventBus, a module of CAITS that quality/imports.mjs does not list for the domain. Let a handler publish the events, and keep the domain free of buses."]
    ] },
  { rule: "domain-imports-only-listed-packages", branch: "the state of the kernel", files: { [entity]: 'import "@ingenioz-it/caits/state/Loadable";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer imports @ingenioz-it/caits/state/Loadable, a module of CAITS that quality/imports.mjs does not list for the domain. Keep the state in the store of the presentation, and let the domain give values."]
    ] },
  { rule: "domain-imports-only-listed-packages", branch: "the dependency injection of the kernel", files: { [entity]: 'import "@ingenioz-it/caits/di/Container";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer imports @ingenioz-it/caits/di/Container, a module of CAITS that quality/imports.mjs does not list for the domain. Declare what the domain needs as a port, and let di.ts give the port its adapter."]
    ] },
  { rule: "domain-imports-only-listed-packages", branch: "another module of the kernel", files: { [entity]: 'import "@ingenioz-it/caits/http/failureOf";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer imports @ingenioz-it/caits/http/failureOf, a module of CAITS that quality/imports.mjs does not list for the domain. Move the code that needs it out of the domain."]
    ] },
  { rule: "domain-imports-only-listed-packages", branch: "a package that the list holds", packages: { ...allowed, domain: [...allowed.domain, "uuid"] }, files: { [entity]: 'import "uuid";\n\nexport class Note {}\n' }, expected: [] },
  { rule: "domain-imports-only-listed-packages", branch: "a module of a folder that the list holds", packages: { ...allowed, domain: [...allowed.domain, "uuid/*"] }, files: { [entity]: 'import "uuid/v4";\n\nexport class Note {}\n' }, expected: [] },
  { rule: "domain-imports-only-listed-packages", branch: "without a list", packages: {}, files: { [entity]: 'import "uuid";\n\nexport class Note {}\n' }, expected: [] },
  { rule: "application-imports-only-listed-packages", branch: "a Node API", files: { [handler]: 'import { randomUUID } from "node:crypto";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { randomUUID(); return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer imports node:crypto, a Node API that quality/imports.mjs does not list for the application. Declare what it needs as a port in src/backend/notes/domain/port/, implement it in the infra, and give the port its adapter in src/backend/notes/di.ts; or, to use node:crypto in the application anyway, add it to the application in quality/imports.mjs."]
    ] },
  { rule: "application-imports-only-listed-packages", branch: "a package", files: { [handler]: 'import "lodash";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer imports lodash, a package that quality/imports.mjs does not list for the application. Declare what it needs as a port in src/backend/notes/domain/port/, implement it in the infra, and give the port its adapter in src/backend/notes/di.ts; or, to use lodash in the application anyway, add it to the application in quality/imports.mjs."]
    ] },
  { rule: "application-imports-only-listed-packages", branch: "the state of the kernel", files: { [handler]: 'import "@ingenioz-it/caits/state/Loadable";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer imports @ingenioz-it/caits/state/Loadable, a module of CAITS that quality/imports.mjs does not list for the application. Keep the state in the store of the presentation, and publish an event that the store hears."]
    ] },
  { rule: "application-imports-only-listed-packages", branch: "the dependency injection of the kernel", files: { [handler]: 'import "@ingenioz-it/caits/di/Container";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer imports @ingenioz-it/caits/di/Container, a module of CAITS that quality/imports.mjs does not list for the application. Depend on a port of the domain, and let di.ts give it its adapter."]
    ] },
  { rule: "application-imports-only-listed-packages", branch: "another module of the kernel", files: { [handler]: 'import "@ingenioz-it/caits/messaging/Controller";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer imports @ingenioz-it/caits/messaging/Controller, a module of CAITS that quality/imports.mjs does not list for the application. Move the code that needs it into the presentation or the infra."]
    ] },
  { rule: "presentation-imports-only-listed-packages", branch: "a package", packages: { ...allowed, presentation: ["@ingenioz-it/caits/*"] }, files: { [controller]: `import { format } from "date-fns";\n${project[controller]}` }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 1, "The presentation layer imports date-fns, a package that quality/imports.mjs does not list for the presentation. Add it to the presentation in quality/imports.mjs, or move the code that needs it to a layer whose list holds it."]
    ] },
  { rule: "infra-imports-only-listed-packages", branch: "a Node API", packages: { ...allowed, infra: [] }, files: { [backendAdapter]: `import "node:fs";\n${project[backendAdapter]}` }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.ts", 1, "The infra layer imports node:fs, a Node API that quality/imports.mjs does not list for the infra. Add it to the infra in quality/imports.mjs, or move the code that needs it to a layer whose list holds it."]
    ] },
  { rule: "di-imports-only-listed-packages", branch: "a Node API", packages: { ...allowed, di: ["@ingenioz-it/caits/di/Container"] }, files: { "src/backend/notes/di.ts": `import "node:path";\n${project["src/backend/notes/di.ts"]}` }, expected: [
      ["src/backend/notes/di.ts", 1, "This di.ts imports node:path, a Node API that quality/imports.mjs does not list for di.ts. Add it to di in quality/imports.mjs, or move the code that needs it to a layer whose list holds it."]
    ] },
  {
    rule: "context-map-imports-only-listed-packages", branch: "a package",
    packages: { ...allowed, contextMap: ["@ingenioz-it/caits/messaging/ContextMap", "@ingenioz-it/caits/messaging/FrontendContextMap"] },
    files: { [contextMap]: `import "lodash";\n${project[contextMap]}` }, expected: [
      ["src/backend/notes/context-map.ts", 1, "The context map imports lodash, a package that quality/imports.mjs does not list for the context map. Add it to contextMap in quality/imports.mjs, or move the code that needs it to a layer whose list holds it."]
    ]
  },
  { rule: "entity-without-port", branch: "an entity", files: { [entity]: 'import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class Note { repository?: NoteRepository; }\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The entity Note imports the port NoteRepository (src/backend/notes/domain/port/note-repository/NoteRepository.js), but an entity or a value object holds business rules, and never talks to a port. Let the handler call NoteRepository, and give Note the values it needs."]
    ] },
  {
    rule: "entity-without-port", branch: "a value object",
    files: { "src/backend/notes/domain/value-object/Text.ts": 'import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class Text { repository?: NoteRepository; }\n' }, expected: [
      ["src/backend/notes/domain/value-object/Text.ts", 1, "The value object Text imports the port NoteRepository (src/backend/notes/domain/port/note-repository/NoteRepository.js), but an entity or a value object holds business rules, and never talks to a port. Let the handler call NoteRepository, and give Text the values it needs."]
    ]
  },

  { rule: "backend-use-case-shape", branch: "out of the folder of a use case", files: { "src/backend/notes/command/add-note.handler.ts": "export class AddNoteHandler {}\n" }, expected: [
      ["src/backend/notes/command/add-note.handler.ts", undefined, "add-note.handler.ts is in command/ but in no folder of a use case: command/ holds one folder per use case. Move it to src/backend/notes/command/add-note/add-note.handler.ts."]
    ] },
  { rule: "backend-use-case-shape", branch: "a name that does not start with its use case", files: { "src/backend/notes/command/add-note/add.handler.ts": "import type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n" }, expected: [
      ["src/backend/notes/command/add-note/add.handler.ts", undefined, "add.handler.ts does not start with the name of its use case, add-note. Rename it add-note.handler.ts."]
    ] },
  { rule: "backend-use-case-shape", branch: "a test whose name says no layer, next to one controller", files: { "src/backend/notes/command/add-note/add-note.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.test.ts", undefined, "add-note.test.ts is a test of the use case add-note, but its name does not say the layer that it tests. Rename it add-note.application.test.ts if it tests the handler, or add-note.http.presentation.test.ts if it tests the controller add-note.http.controller.ts."]
    ] },
  { rule: "backend-use-case-shape", branch: "a test whose name says no layer, without a controller", files: { "src/backend/notes/command/remove-note/remove-note.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/command/remove-note/remove-note.test.ts", undefined, "remove-note.test.ts is a test of the use case remove-note, but its name does not say the layer that it tests. Rename it remove-note.application.test.ts if it tests the handler, or remove-note.{name}.presentation.test.ts if it tests the controller remove-note.{name}.controller.ts."]
    ] },
  {
    rule: "backend-use-case-shape", branch: "a test whose name says no layer, next to two controllers",
    files: {
      "src/backend/notes/command/add-note/add-note.test.ts": "test();\n",
      "src/backend/notes/command/add-note/add-note.form.controller.ts": 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteFormController extends Controller {}\n'
    },
    expected: [
      ["src/backend/notes/command/add-note/add-note.test.ts", undefined, "add-note.test.ts is a test of the use case add-note, but its name does not say the layer that it tests. Rename it add-note.application.test.ts if it tests the handler, or add-note.form.presentation.test.ts if it tests the controller add-note.form.controller.ts, or add-note.http.presentation.test.ts if it tests the controller add-note.http.controller.ts."]
    ]
  },
  { rule: "backend-use-case-shape", branch: "another file", files: { "src/backend/notes/command/add-note/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/backend/notes/command/add-note/helpers.ts", undefined, "helpers.ts is not a file of a use case: command/add-note/ holds add-note.dto.ts, add-note.handler.ts and add-note.application.test.ts, and its controllers add-note.{name}.controller.ts, each with its test add-note.{name}.presentation.test.ts. Move its code into add-note.handler.ts, or into src/backend/notes/domain/ if another use case needs it."]
    ] },
  { rule: "backend-use-case-shape", branch: "a DTO file that exports the handler of its use case", files: { "src/backend/notes/command/add-note/add-note.dto.ts": 'export { AddNoteHandler } from "./add-note.handler.js";\nexport class AddNoteCommand {}\nexport class AddNoteOutput {}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.dto.ts", 1, "add-note.dto.ts exports AddNoteHandler from ./add-note.handler.js, but a DTO file exports only its DTOs, the classes that it declares, and the unions of these classes: who imports a DTO gets the DTOs of its use case, and nothing more. Remove the export."]
    ] },
  { rule: "backend-use-case-shape", branch: "a DTO file that exports all of a module", files: { "src/backend/notes/command/add-note/add-note.dto.ts": 'export * from "#context/domain/value-object/Text.js";\nexport class AddNoteCommand {}\nexport class AddNoteOutput {}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.dto.ts", 1, "add-note.dto.ts exports all of #context/domain/value-object/Text.js, but a DTO file exports only its DTOs, the classes that it declares, and the unions of these classes: who imports a DTO gets the DTOs of its use case, and nothing more. Remove the export."]
    ] },
  { rule: "backend-use-case-shape", branch: "a DTO file that exports a type", files: { "src/backend/notes/command/add-note/add-note.dto.ts": "export class AddNoteCommand {}\nexport class AddNoteOutput {}\nexport type Text = string;\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.dto.ts", 3, "add-note.dto.ts exports Text as a type, but a DTO file exports only its DTOs, the classes that it declares, and the unions of these classes: who imports a DTO gets the DTOs of its use case, and nothing more. Make Text a class, or move it into src/backend/notes/domain/."]
    ] },
  { rule: "backend-use-case-shape", branch: "a DTO file that exports a union of its DTOs", files: { "src/backend/notes/command/add-note/add-note.dto.ts": "export class AddNoteCommand {}\nexport class NoteAdded {}\nexport class NoteRefused {}\nexport type AddNoteAnswer = NoteAdded | NoteRefused;\n" }, expected: [] },
  { rule: "backend-use-case-shape", branch: "a DTO file that exports a union of a DTO and of another type", files: { "src/backend/notes/command/add-note/add-note.dto.ts": "export class AddNoteCommand {}\nexport class AddNoteOutput {}\nexport type AddNoteAnswer = AddNoteOutput | string;\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.dto.ts", 3, "add-note.dto.ts exports AddNoteAnswer as a type, but a DTO file exports only its DTOs, the classes that it declares, and the unions of these classes: who imports a DTO gets the DTOs of its use case, and nothing more. Make AddNoteAnswer a class, or move it into src/backend/notes/domain/."]
    ] },
  { rule: "backend-use-case-shape", branch: "a DTO file that exports a DTO in a list", files: { "src/backend/notes/command/add-note/add-note.dto.ts": "class AddNoteCommand {}\nexport class AddNoteOutput {}\nexport { AddNoteCommand };\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.dto.ts", 3, "add-note.dto.ts exports AddNoteCommand in a list, `export { … }`, but a DTO file exports its DTOs where it declares them, as classes. Write `export` before the class AddNoteCommand."]
    ] },
  { rule: "backend-use-case-shape", branch: "a DTO file that imports the handler of its use case", files: { "src/backend/notes/command/add-note/add-note.dto.ts": 'import { AddNoteHandler } from "./add-note.handler";\n\nexport class AddNoteCommand { static handler = AddNoteHandler; }\nexport class AddNoteOutput {}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.dto.ts", 1, "add-note.dto.ts imports src/backend/notes/command/add-note/add-note.handler, the handler of its use case, but the handler imports the DTOs, not the other way: who imports a DTO gets the DTOs of its use case, and nothing more. Remove the import."]
    ] },
  { rule: "frontend-use-case-shape", branch: "a controller", files: { "src/frontend/notes/query/list-notes/list-notes.http.controller.ts": "export class ListNotesHttpController {}\n" }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.http.controller.ts", undefined, "list-notes.http.controller.ts is a controller, but a use case of the frontend has none: the store sends its DTOs to the message bus. Remove it, and let src/frontend/notes/presentation/store/notesStore.ts send the DTO of list-notes."]
    ] },
  { rule: "frontend-use-case-shape", branch: "an event", files: { "src/frontend/notes/query/list-notes/NotesLoaded.ts": 'export class NotesLoaded { readonly type = "notes.loaded" as const; }\n' }, expected: [
      ["src/frontend/notes/query/list-notes/NotesLoaded.ts", undefined, "NotesLoaded.ts is an event, but the events of a frontend context live in event/. Move it to src/frontend/notes/event/NotesLoaded.ts."]
    ] },
  { rule: "frontend-use-case-shape", branch: "out of the folder of a use case", files: { "src/frontend/notes/query/list-notes.dto.ts": "export class ListNotesQuery {}\n" }, expected: [
      ["src/frontend/notes/query/list-notes.dto.ts", undefined, "list-notes.dto.ts is in query/ but in no folder of a use case: query/ holds one folder per use case. Move it to src/frontend/notes/query/list-notes/list-notes.dto.ts."]
    ] },
  { rule: "frontend-use-case-shape", branch: "a name that does not start with its use case", files: { "src/frontend/notes/query/list-notes/list.handler.ts": "export class ListNotesHandler {}\n" }, expected: [
      ["src/frontend/notes/query/list-notes/list.handler.ts", undefined, "list.handler.ts does not start with the name of its use case, list-notes. Rename it list-notes.handler.ts."]
    ] },
  { rule: "frontend-use-case-shape", branch: "a test whose name says no layer", files: { "src/frontend/notes/query/list-notes/list-notes.test.ts": "test();\n" }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.test.ts", undefined, "list-notes.test.ts is a test of the use case list-notes, but its name does not say the layer that it tests. Rename it list-notes.application.test.ts."]
    ] },
  { rule: "frontend-use-case-shape", branch: "another file", files: { "src/frontend/notes/query/list-notes/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/frontend/notes/query/list-notes/helpers.ts", undefined, "helpers.ts is not a file of a use case: query/list-notes/ holds list-notes.dto.ts, list-notes.handler.ts and list-notes.application.test.ts. Move its code into list-notes.handler.ts, or into src/frontend/notes/domain/ if another use case needs it."]
    ] },
  { rule: "frontend-use-case-shape", branch: "a DTO file that exports the handler of its use case", files: { "src/frontend/notes/query/list-notes/list-notes.dto.ts": 'export { ListNotesHandler } from "./list-notes.handler.js";\nexport class ListNotesQuery {}\n' }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.dto.ts", 1, "list-notes.dto.ts exports ListNotesHandler from ./list-notes.handler.js, but a DTO file exports only its DTOs, the classes that it declares, and the unions of these classes: who imports a DTO gets the DTOs of its use case, and nothing more. Remove the export."]
    ] },
  {
    rule: "use-cases-isolated", branch: "a controller that sends the DTO of another use case",
    files: { "src/backend/notes/query/list-notes/list-notes.http.controller.ts": 'import { AddNoteCommand } from "#context/command/add-note/add-note.dto.js";\n\nexport class ListNotesHttpController extends Controller { toDto() { return new AddNoteCommand(); } }\n' },
    expected: [
      ["src/backend/notes/query/list-notes/list-notes.http.controller.ts", 1, "The use case query/list-notes imports src/backend/notes/command/add-note/add-note.dto.js, a file of the use case command/add-note, but a use case imports nothing from another one: each changes, and goes, alone. Move this controller into src/backend/notes/command/add-note/, since a controller sends the DTO of its own use case: only a socket controller sends those of the other use cases of its context too, which its messages give."]
    ]
  },
  {
    rule: "use-cases-isolated", branch: "a handler that imports another use case",
    files: { "src/backend/notes/command/edit-note/edit-note.handler.ts": 'import "#context/command/add-note/add-note.handler.js";\n\nexport class EditNoteHandler { execute() { return new EditNoteOutput(); } }\n' },
    expected: [
      ["src/backend/notes/command/edit-note/edit-note.handler.ts", 1, "The use case command/edit-note imports src/backend/notes/command/add-note/add-note.handler.js, a file of the use case command/add-note, but a use case imports nothing from another one: each changes, and goes, alone. Move what they share into src/backend/notes/domain/."]
    ]
  },
  {
    rule: "use-cases-isolated", branch: "a timer controller that imports the DTO of another use case, as any controller",
    files: { "src/backend/notes/query/follow-notes/follow-notes.timer.controller.ts": 'import { ForgetNotesCommand } from "#context/command/forget-notes/forget-notes.dto.js";\n\nexport class FollowNotesTimerController extends TimerController { toDto() { return new ForgetNotesCommand(); } }\n' },
    expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.timer.controller.ts", 1, "The use case query/follow-notes imports src/backend/notes/command/forget-notes/forget-notes.dto.js, a file of the use case command/forget-notes, but a use case imports nothing from another one: each changes, and goes, alone. Move this controller into src/backend/notes/command/forget-notes/, since a controller sends the DTO of its own use case: only a socket controller sends those of the other use cases of its context too, which its messages give."]
    ]
  },
  {
    rule: "use-cases-isolated", branch: "a socket controller that sends the DTO of another use case of its context, which its messages give",
    files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": `${SOCKET}import { ForgetNotesCommand } from "#context/command/forget-notes/forget-notes.dto.js";\n\nexport class FollowNotesSocketController extends SocketController { toMessageDto() { return new ForgetNotesCommand(); } }\n` },
    expected: []
  },
  {
    rule: "use-cases-isolated", branch: "a socket controller under another name, and in a file of another name: its class says what it is",
    files: { "src/backend/notes/query/follow-notes/follow-notes.ws.controller.ts": 'import { SocketController as Socket } from "@ingenioz-it/caits/messaging/SocketController";\nimport { ForgetNotesCommand } from "#context/command/forget-notes/forget-notes.dto.js";\n\nexport class FollowNotesWsController extends Socket { toMessageDto() { return new ForgetNotesCommand(); } }\n' },
    expected: []
  },
  {
    rule: "use-cases-isolated", branch: "a socket controller through the namespace of its module",
    files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": 'import * as Kernel from "@ingenioz-it/caits/messaging/SocketController";\nimport { ForgetNotesCommand } from "#context/command/forget-notes/forget-notes.dto.js";\n\nexport class FollowNotesSocketController extends Kernel.SocketController { toMessageDto() { return new ForgetNotesCommand(); } }\n' },
    expected: []
  },
  {
    rule: "use-cases-isolated", branch: "a controller of requests in a file named as a socket controller: its class says what it is",
    files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\nimport { ForgetNotesCommand } from "#context/command/forget-notes/forget-notes.dto.js";\n\nexport class FollowNotesSocketController extends Controller { toDto() { return new ForgetNotesCommand(); } }\n' },
    expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts", 2, "The use case query/follow-notes imports src/backend/notes/command/forget-notes/forget-notes.dto.js, a file of the use case command/forget-notes, but a use case imports nothing from another one: each changes, and goes, alone. Move this controller into src/backend/notes/command/forget-notes/, since a controller sends the DTO of its own use case: only a socket controller sends those of the other use cases of its context too, which its messages give."]
    ]
  },
  {
    rule: "use-cases-isolated", branch: "a class named SocketController that the kernel does not give",
    files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": 'import { ForgetNotesCommand } from "#context/command/forget-notes/forget-notes.dto.js";\n\nclass SocketController {}\nexport class FollowNotesSocketController extends SocketController { toMessageDto() { return new ForgetNotesCommand(); } }\n' },
    expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts", 1, "The use case query/follow-notes imports src/backend/notes/command/forget-notes/forget-notes.dto.js, a file of the use case command/forget-notes, but a use case imports nothing from another one: each changes, and goes, alone. Move this controller into src/backend/notes/command/forget-notes/, since a controller sends the DTO of its own use case: only a socket controller sends those of the other use cases of its context too, which its messages give."]
    ]
  },
  {
    rule: "use-cases-isolated", branch: "a socket controller that imports the handler of another use case of its context",
    files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": `${SOCKET}import { ForgetNotesHandler } from "#context/command/forget-notes/forget-notes.handler.js";\n\nexport class FollowNotesSocketController extends SocketController { handler = ForgetNotesHandler; }\n` },
    expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts", 2, "The use case query/follow-notes imports src/backend/notes/command/forget-notes/forget-notes.handler.js, a file of the use case command/forget-notes, but a use case imports nothing from another one: each changes, and goes, alone. Move what they share into src/backend/notes/domain/."]
    ]
  },
  {
    rule: "use-cases-isolated", branch: "a socket controller that sends the DTO of a use case of shared",
    files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": `${SOCKET}import { AnnounceCommand } from "#shared/command/announce/announce.dto.js";\n\nexport class FollowNotesSocketController extends SocketController { toMessageDto() { return new AnnounceCommand(); } }\n` },
    expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts", 2, "The use case query/follow-notes imports src/backend/shared/command/announce/announce.dto.js, a file of the use case command/announce of shared, but a use case imports nothing from another one: each changes, and goes, alone. Move what they share into src/backend/notes/domain/."]
    ]
  },
  { rule: "use-cases-isolated", branch: "a use case of shared", files: { [handler]: 'import "#shared/command/announce/announce.dto.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The use case command/add-note imports src/backend/shared/command/announce/announce.dto.js, a file of the use case command/announce of shared, but a use case imports nothing from another one: each changes, and goes, alone. Move what they share into src/backend/notes/domain/."]
    ] },
  { rule: "handler-answers-output", branch: "a handler without execute", files: { [handler]: "export class AddNoteHandler {}\n" }, expected: [
      [handler, undefined, "add-note.handler.ts has no execute, but a backend handler answers with output DTOs, classes of the DTO file of its use case. Give execute the type of its answers, `Promise<AddMessageOutput>`, or `Promise<MessageKeptOutput | MessageRefusedOutput>` for two, and declare each class in the DTO file."]
    ] },
  { rule: "handler-answers-output", branch: "an execute without a return type", files: { [handler]: "export class AddNoteHandler {\n  execute() { return new AddNoteOutput(); }\n}\n" }, expected: [
      [handler, 2, "AddNoteHandler.execute has no return type, but a backend handler answers with output DTOs, classes of the DTO file of its use case. Give execute the type of its answers, `Promise<AddMessageOutput>`, or `Promise<MessageKeptOutput | MessageRefusedOutput>` for two, and declare each class in the DTO file."]
    ] },
  {
    rule: "handler-answers-output", branch: "an execute that answers with what is not a DTO",
    files: { [handler]: 'import type { Note } from "#context/domain/entity/Note.js";\nexport class AddNoteHandler { async execute(): Promise<Note | void> {} }\n' },
    expected: [[handler, 2, "AddNoteHandler.execute answers with `Note` and `void`, which are not DTOs of its use case, but a backend handler answers with output DTOs, classes of the DTO file of its use case. Give execute the type of its answers, `Promise<AddMessageOutput>`, or `Promise<MessageKeptOutput | MessageRefusedOutput>` for two, and declare each class in the DTO file."]]
  },
  {
    rule: "handler-answers-output", branch: "one of its answers is not a DTO, in a class without a name",
    files: { [handler]: 'import type { AddNoteOutput } from "./add-note.dto.js";\nexport default class { execute(): AddNoteOutput | string[] { return []; } }\n' },
    expected: [[handler, 2, "Its execute answers with `string[]`, which is not a DTO of its use case, but a backend handler answers with output DTOs, classes of the DTO file of its use case. Give execute the type of its answers, `Promise<AddMessageOutput>`, or `Promise<MessageKeptOutput | MessageRefusedOutput>` for two, and declare each class in the DTO file."]]
  },
  {
    rule: "handler-answers-output", branch: "several answers, each a DTO of the use case",
    files: { [handler]: 'import type { AddNoteOutput, NoteRefused } from "./add-note.dto.js";\nexport class AddNoteHandler { async execute(): Promise<AddNoteOutput | NoteRefused> { return new AddNoteOutput(); } }\n' },
    expected: []
  },
  {
    rule: "handler-answers-output", branch: "a union of the DTOs of the use case, which the DTO file exports",
    files: { [handler]: 'import type { AddNoteAnswer } from "./add-note.dto.js";\nexport class AddNoteHandler { async execute(): Promise<AddNoteAnswer> { return new AddNoteOutput(); } }\n' },
    expected: []
  },
  { rule: "handler-answers-output", branch: "a handler of the frontend", files: { "src/frontend/notes/query/list-notes/list-notes.handler.ts": "export class ListNotesHandler { execute(): void {} }\n" }, expected: [] },
  {
    rule: "handler-answers-output", branch: "an execute that is a property whose value is a function",
    files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler {\n  execute = async (): Promise<AddNoteOutput> => new AddNoteOutput();\n}\n' }, expected: []
  },
  {
    rule: "handler-answers-output", branch: "an execute that is a property, and answers with what is not a DTO",
    files: { [handler]: "export class AddNoteHandler {\n  execute = (): string => \"\";\n}\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 2, "AddNoteHandler.execute answers with `string`, which is not a DTO of its use case, but a backend handler answers with output DTOs, classes of the DTO file of its use case. Give execute the type of its answers, `Promise<AddMessageOutput>`, or `Promise<MessageKeptOutput | MessageRefusedOutput>` for two, and declare each class in the DTO file."]
    ]
  },
  { rule: "handler-answers-output", branch: "a DTO that the handler imports without the extension of its file", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto";\n\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a controller of another name than its file", files: { [controller]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class PostNoteController extends Controller {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a class that extends nothing", files: { [controller]: "export class AddNoteHttpController {}\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 1, "AddNoteHttpController extends nothing, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class AddNoteHttpController extends Controller`, with Controller from @ingenioz-it/caits/messaging/Controller."]
    ] },
  { rule: "controller-extends-controller", branch: "a class that is not exported", files: { [controller]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nclass AddNoteHttpController extends Controller {}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 3, "AddNoteHttpController is not exported, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class AddNoteHttpController extends Controller`, with Controller from @ingenioz-it/caits/messaging/Controller."]
    ] },
  { rule: "controller-extends-controller", branch: "a class whose name does not end with Controller", files: { [controller]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteHttp extends Controller {}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 3, "AddNoteHttp does not end with Controller, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class AddNoteHttpController extends Controller`, with Controller from @ingenioz-it/caits/messaging/Controller."]
    ] },
  { rule: "controller-extends-controller", branch: "a start controller", files: { "src/backend/notes/command/watch-notes/watch-notes.start.controller.ts": 'import { StartController } from "@ingenioz-it/caits/messaging/StartController";\n\nexport class WatchNotesStartController extends StartController {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a start controller that extends nothing", files: { "src/backend/notes/command/watch-notes/watch-notes.start.controller.ts": "export class WatchNotesStartController {}\n" }, expected: [
      ["src/backend/notes/command/watch-notes/watch-notes.start.controller.ts", 1, "WatchNotesStartController extends nothing, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class WatchNotesStartController extends StartController`, with StartController from @ingenioz-it/caits/messaging/StartController."]
    ] },
  { rule: "controller-extends-controller", branch: "a timer controller", files: { "src/backend/notes/command/purge-notes/purge-notes.timer.controller.ts": 'import { TimerController } from "@ingenioz-it/caits/messaging/TimerController";\n\nexport class PurgeNotesTimerController extends TimerController {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a timer controller that extends nothing", files: { "src/backend/notes/command/purge-notes/purge-notes.timer.controller.ts": "export class PurgeNotesTimerController {}\n" }, expected: [
      ["src/backend/notes/command/purge-notes/purge-notes.timer.controller.ts", 1, "PurgeNotesTimerController extends nothing, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class PurgeNotesTimerController extends TimerController`, with TimerController from @ingenioz-it/caits/messaging/TimerController."]
    ] },
  { rule: "controller-extends-controller", branch: "an event controller", files: { "src/backend/notes/query/follow-notes/follow-notes.event.controller.ts": 'import { EventController } from "@ingenioz-it/caits/messaging/EventController";\n\nexport class FollowNotesEventController extends EventController {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "an event controller that extends nothing", files: { "src/backend/notes/query/follow-notes/follow-notes.event.controller.ts": "export class FollowNotesEventController {}\n" }, expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.event.controller.ts", 1, "FollowNotesEventController extends nothing, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class FollowNotesEventController extends EventController`, with EventController from @ingenioz-it/caits/messaging/EventController."]
    ] },
  { rule: "controller-extends-controller", branch: "a socket controller", files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": 'import { SocketController } from "@ingenioz-it/caits/messaging/SocketController";\n\nexport class FollowNotesSocketController extends SocketController {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a socket controller under another name", files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": 'import { SocketController as Socket } from "@ingenioz-it/caits/messaging/SocketController";\n\nexport class FollowNotesSocketController extends Socket {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a controller through the namespace of its module", files: { [controller]: 'import * as Kernel from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteHttpController extends Kernel.Controller {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a controller that a list exports", files: { [controller]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nclass AddNoteHttpController extends Controller {}\nexport { AddNoteHttpController };\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a class that extends a controller that the kernel does not give", files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": "class SocketController {}\nexport class FollowNotesSocketController extends SocketController {}\n" }, expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts", 2, "FollowNotesSocketController extends a SocketController that the file does not import from CAITS, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class FollowNotesSocketController extends SocketController`, with SocketController from @ingenioz-it/caits/messaging/SocketController."]
    ] },
  { rule: "controller-extends-controller", branch: "a controller of another kind than the name of its file says", files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": 'import { EventController } from "@ingenioz-it/caits/messaging/EventController";\n\nexport class FollowNotesSocketController extends EventController {}\n' }, expected: [] },
  { rule: "controller-extends-controller", branch: "a socket controller that extends nothing", files: { "src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts": "export class FollowNotesSocketController {}\n" }, expected: [
      ["src/backend/notes/query/follow-notes/follow-notes.socket.controller.ts", 1, "FollowNotesSocketController extends nothing, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class FollowNotesSocketController extends SocketController`, with SocketController from @ingenioz-it/caits/messaging/SocketController."]
    ] },
  { rule: "controller-extends-controller", branch: "no class", files: { [controller]: "export const handle = () => null;\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", undefined, "add-note.http.controller.ts holds no exported class …Controller, but a controller is an exported class …Controller that extends a controller of CAITS: Controller for a request, StartController for the start of the backend, TimerController for a timer, EventController for the events that the handlers publish, SocketController for a WebSocket. Write `export class …Controller extends Controller`, with Controller from @ingenioz-it/caits/messaging/Controller."]
    ] },
  { rule: "controllers-read-the-request-of-caits", branch: "the Request of CAITS", files: { [controller]: `import { Controller } from "@ingenioz-it/caits/messaging/Controller";
import type { Request } from "@ingenioz-it/caits/messaging/Request";

export class AddNoteHttpController extends Controller { toDto(request: Request) {} }
` }, expected: [] },
  { rule: "controllers-read-the-request-of-caits", branch: "the Request of the web, without an import", files: { [controller]: `import { Controller } from "@ingenioz-it/caits/messaging/Controller";

export class AddNoteHttpController extends Controller { toDto(request: Request) {} }
` }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 3, "This controller names the Request of the web, which reads its body once only, but a controller reads the Request of CAITS, which gives the content of the body at each call. Import it: `import type { Request } from \"@ingenioz-it/caits/messaging/Request\"`."]
    ] },
  { rule: "controllers-read-the-request-of-caits", branch: "a Request of another module", files: { [controller]: `import { Controller } from "@ingenioz-it/caits/messaging/Controller";
import type { Request } from "undici";

export class AddNoteHttpController extends Controller { toDto(request: Request) {} }
` }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 4, "This controller names the Request of the web, which reads its body once only, but a controller reads the Request of CAITS, which gives the content of the body at each call. Import it: `import type { Request } from \"@ingenioz-it/caits/messaging/Request\"`."]
    ] },
  { rule: "controllers-read-the-request-of-caits", branch: "the Request of the web by globalThis, beside that of CAITS", files: { [controller]: `import { Controller } from "@ingenioz-it/caits/messaging/Controller";
import type { Request } from "@ingenioz-it/caits/messaging/Request";

export class AddNoteHttpController extends Controller { toDto(request: Request, other: globalThis.Request) {} }
` }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 4, "This controller names the Request of the web, which reads its body once only, but a controller reads the Request of CAITS, which gives the content of the body at each call. Write `Request`, which the file imports from CAITS."]
    ] },
  { rule: "controllers-read-the-request-of-caits", branch: "a controller that builds a request", files: { [controller]: `import { Controller } from "@ingenioz-it/caits/messaging/Controller";

export class AddNoteHttpController extends Controller {
  toDto() { return new globalThis.Request("http://localhost/"); }
}
` }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 4, "This controller builds a Request, but a controller reads the request that CAITS gives to its methods. Remove `new Request(…)`."]
    ] },
  { rule: "controllers-read-the-request-of-caits", branch: "an adapter that builds the Request of the web", files: { [backendAdapter]: "export const asked = (url: string): Request => new Request(url);\n" }, expected: [] },

  { rule: "handlers-and-controllers-immutable", branch: "a handler whose constructor declares a property that is not readonly", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler {\n  constructor(private readonly notes: NoteRepository, private clock: Clock, plain: number) {}\n\n  execute(): AddNoteOutput { return new AddNoteOutput(); }\n}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 4, "AddNoteHandler has the property clock, which is not readonly, but a handler is immutable: CAITS builds a handler once, and it serves every request. Write `readonly clock`, and keep what belongs to one request in the method that serves it."]
    ] },
  { rule: "handlers-and-controllers-immutable", branch: "a handler with properties of its own, readonly or not", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler {\n  private readonly limit = 10;\n  private count = 0;\n\n  execute(): AddNoteOutput { return new AddNoteOutput(); }\n}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 4, "AddNoteHandler has the property limit, but a handler has no property but those that its constructor declares readonly, its dependencies: CAITS builds a handler once, and it serves every request. Make limit a constant of the file, or a dependency of the constructor."],
      ["src/backend/notes/command/add-note/add-note.handler.ts", 5, "AddNoteHandler has the property count, which is not readonly, but a handler is immutable: CAITS builds a handler once, and it serves every request. Write `readonly count`, and keep what belongs to one request in the method that serves it."]
    ] },
  { rule: "handlers-and-controllers-immutable", branch: "a handler with a property on the line of a method", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler { private count = 0; execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 3, "AddNoteHandler has the property count, which is not readonly, but a handler is immutable: CAITS builds a handler once, and it serves every request. Write `readonly count`, and keep what belongs to one request in the method that serves it."]
    ] },
  { rule: "handlers-and-controllers-immutable", branch: "a handler whose execute is a property", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler {\n  execute = (): AddNoteOutput => new AddNoteOutput();\n}\n' }, expected: [] },
  { rule: "handlers-and-controllers-immutable", branch: "a class that the handler file does not export", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nclass Count {\n  value = 0;\n}\n\nexport class AddNoteHandler {\n  execute(): AddNoteOutput { void new Count(); return new AddNoteOutput(); }\n}\n' }, expected: [] },
  { rule: "handlers-and-controllers-immutable", branch: "a handler without a name", files: { [handler]: 'import { AddNoteOutput } from "./add-note.dto.js";\n\nexport default class {\n  count = 0;\n\n  execute(): AddNoteOutput { return new AddNoteOutput(); }\n}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 4, "Its class has the property count, which is not readonly, but a handler is immutable: CAITS builds a handler once, and it serves every request. Write `readonly count`, and keep what belongs to one request in the method that serves it."]
    ] },
  { rule: "handlers-and-controllers-immutable", branch: "a controller with properties that are not readonly", files: { [controller]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteHttpController extends Controller {\n  protected readonly maxSize = 10;\n  private sent = 0;\n\n  constructor(bus: MessageBus, private rooms: Rooms, private readonly clock: Clock) { super(bus); }\n}\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 5, "AddNoteHttpController has the property sent, which is not readonly, but a controller is immutable: CAITS builds a controller once, and it serves every request. Write `readonly sent`, and keep what belongs to one request in the method that serves it."],
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 7, "AddNoteHttpController has the property rooms, which is not readonly, but a controller is immutable: CAITS builds a controller once, and it serves every request. Write `readonly rooms`, and keep what belongs to one request in the method that serves it."]
    ] },
  { rule: "handlers-and-controllers-immutable", branch: "a handler of the frontend", files: { "src/frontend/notes/query/list-notes/list-notes.handler.ts": "export class ListNotesHandler {\n  readonly limit = 10;\n  count = 0;\n}\n" }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.handler.ts", 2, "ListNotesHandler has the property limit, but a handler has no property but those that its constructor declares readonly, its dependencies: CAITS builds a handler once per page, and it serves every DTO of the page. Make limit a constant of the file, or a dependency of the constructor."],
      ["src/frontend/notes/query/list-notes/list-notes.handler.ts", 3, "ListNotesHandler has the property count, which is not readonly, but a handler is immutable: CAITS builds a handler once per page, and it serves every DTO of the page. Write `readonly count`, and keep what belongs to one DTO in the method that serves it."]
    ] },
  { rule: "handlers-and-controllers-immutable", branch: "a handler of the frontend whose constructor declares its dependencies readonly", files: { "src/frontend/notes/query/list-notes/list-notes.handler.ts": "export class ListNotesHandler {\n  constructor(private readonly notes: NotesGateway, readonly clock: Clock) {}\n}\n" }, expected: [] },
  { rule: "handlers-and-controllers-immutable", branch: "a controller of the frontend, which frontend-use-case-shape refuses", files: { "src/frontend/notes/query/list-notes/list-notes.http.controller.ts": "export class ListNotesHttpController {\n  sent = 0;\n}\n" }, expected: [] },
  { rule: "handlers-and-controllers-immutable", branch: "a DTO", files: { "src/backend/notes/command/add-note/add-note.dto.ts": "export class AddNoteCommand {\n  text = \"\";\n}\nexport class AddNoteOutput {}\n" }, expected: [] },
  { rule: "use-case-test-drives-scenario", branch: "a test of a use case of the backend, each test on its own", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": `describe("add note", () => {
  test("adds a note", async ({ app }) => {
    await applicationScenario(app).givenTheDto(new AddNoteCommand()).expectTheOutputToBe(new AddNoteOutput());
  });
  test("adds a second note", async ({ app }) => {
    await app.send(new AddNoteCommand());
    await applicationScenario(app).givenTheDto(new AddNoteCommand()).expectTheOutputToBe(new AddNoteOutput());
  });
  test("keeps the note", async ({ app }) => {
    await app.send(new AddNoteCommand());
    expect(await app.get(NoteRepository).all()).toHaveLength(1);
  });
  test.for(["a", "b"])("keeps the note %s", async (text, { app }) => {
    await app.send(new AddNoteCommand(text));
  });
  test.each([1])(\`keeps \${"one"} note\`, async ({ app }) => {
    await app.send(new AddNoteCommand());
  });
});
` }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 9, "The test \"keeps the note\" at line 9 of add-note.application.test.ts does not call applicationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with applicationScenario(app).givenTheDto(…); app.send(…) may still prepare the state."],
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 13, "The test \"keeps the note %s\" at line 13 of add-note.application.test.ts does not call applicationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with applicationScenario(app).givenTheDto(…); app.send(…) may still prepare the state."],
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 16, "The test at line 16 of add-note.application.test.ts does not call applicationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with applicationScenario(app).givenTheDto(…); app.send(…) may still prepare the state."]
    ] },
  { rule: "use-case-test-drives-scenario", branch: "a test written with it", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'it("keeps the note", ({ app }) => app.send(new AddNoteCommand()));\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "The test \"keeps the note\" at line 1 of add-note.application.test.ts does not call applicationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with applicationScenario(app).givenTheDto(…); app.send(…) may still prepare the state."]
    ] },
  { rule: "use-case-test-drives-scenario", branch: "a test of a table, in a tagged template", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'test.each`text\n${"a"}`("keeps the note $text", () => {});\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "The test \"keeps the note $text\" at line 1 of add-note.application.test.ts does not call applicationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with applicationScenario(app).givenTheDto(…); app.send(…) may still prepare the state."]
    ] },
  {
    rule: "use-case-test-drives-scenario", branch: "a test of a controller of the backend",
    files: { "src/backend/notes/command/add-note/add-note.http.presentation.test.ts": 'test("answers 201", ({ app }) => presentationScenario(app).givenTheRequest("POST", "/api/notes").expectTheResponseToBe(201));\ntest("answers 400", ({ app }) => app.handle(new Request("/api/notes")));\n' },
    expected: [
      ["src/backend/notes/command/add-note/add-note.http.presentation.test.ts", 2, "The test \"answers 400\" at line 2 of add-note.http.presentation.test.ts does not call presentationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with presentationScenario(app).givenTheRequest(…), or givenTheSocket(…), givenTheStart(…), givenTheTimer(…) or givenTheEvent(…); app.send(…) may still prepare the state."]
    ]
  },
  {
    rule: "use-case-test-drives-scenario", branch: "a test of a use case of the frontend",
    files: { "src/frontend/notes/query/list-notes/list-notes.application.test.ts": 'test("lists the notes", ({ app }) => applicationScenario(app).givenTheDto(new ListNotesQuery()));\ntest("lists no note", ({ app }) => app.send(new ListNotesQuery()));\n' },
    expected: [
      ["src/frontend/notes/query/list-notes/list-notes.application.test.ts", 2, "The test \"lists no note\" at line 2 of list-notes.application.test.ts does not call applicationScenario, but each test of a use case drives the use case through the scenario of its layer. Drive its action with applicationScenario(app).givenTheDto(…); app.send(…) may still prepare the state."]
    ]
  },
  { rule: "use-case-test-drives-scenario", branch: "a test of a view, which mounts it", files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.presentation.test.ts": 'test("shows the notes", () => mountView(NotesBlock));\n' }, expected: [] },
  { rule: "use-case-test-drives-scenario", branch: "a test of a controller of the frontend, which frontend-use-case-shape refuses", files: { "src/frontend/notes/query/list-notes/list-notes.http.presentation.test.ts": 'test("answers", ({ app }) => app.send(new ListNotesQuery()));\n' }, expected: [] },
  { rule: "use-case-test-drives-scenario", branch: "a test of the domain", files: { "src/backend/notes/domain/entity/Note.domain.test.ts": 'test("refuses an empty text", () => new Note(""));\n' }, expected: [] },
  { rule: "frontend-event-shape", branch: "an event in a folder", files: { "src/frontend/notes/event/loaded/NotesLoaded.ts": 'export class NotesLoaded { readonly type = "notes.loaded" as const; }\n' }, expected: [
      ["src/frontend/notes/event/loaded/NotesLoaded.ts", undefined, "loaded/NotesLoaded.ts is not an event file: the events of a frontend context are in event/, one file per event, at its root. Move it to src/frontend/notes/event/NotesLoaded.ts."]
    ] },
  { rule: "event-file-exports-its-event", branch: "several exports", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded { readonly type = "notes.loaded" as const; }\nexport const LIMIT = 10;\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "NotesLoaded.ts exports 2 names (NotesLoaded, LIMIT), but an event file exports only its event. Move LIMIT into NotesLoaded as a static member, or to a file of its own."]
    ] },
  { rule: "event-file-exports-its-event", branch: "no export", files: { "src/frontend/notes/event/NotesLoaded.ts": "class NotesLoaded {}\n" }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", undefined, "NotesLoaded.ts exports nothing, but an event file exports its event. Write `export class … { readonly type = \"notes.…\" as const; }`."]
    ] },
  { rule: "event-file-exports-its-event", branch: "an event of another name than its file", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class Loaded { readonly type = "notes.loaded" as const; }\n' }, expected: [] },
  { rule: "event-file-exports-its-event", branch: "another kind", files: { "src/frontend/notes/event/NotesLoaded.ts": "export function NotesLoaded() {}\n" }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 1, "NotesLoaded.ts exports NotesLoaded as a function, but an event is a class, or a type that joins events. Write `export class NotesLoaded`."]
    ] },
  { rule: "event-type-names-context", branch: "another type", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  readonly type = "notes.load" as const;\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "The type of NotesLoaded is \"notes.load\", but it must be \"notes.loaded\": the name of its context, then the name of the event without the context, in kebab-case. Write `readonly type = \"notes.loaded\" as const`."]
    ] },
  { rule: "event-type-names-context", branch: "a type that is not a string", files: { "src/frontend/notes/event/NotesLoaded.ts": "export class NotesLoaded {\n  readonly type = 1;\n}\n" }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "The type of NotesLoaded is not a string, but it must be \"notes.loaded\": the name of its context, then the name of the event without the context, in kebab-case. Write `readonly type = \"notes.loaded\" as const`."]
    ] },
  { rule: "event-type-names-context", branch: "a type that is not readonly", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  type = "notes.loaded" as const;\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "The type of NotesLoaded is not readonly, but the type keeps each class of event distinct for TypeScript, which compares classes by their shape. Write `readonly type = \"notes.loaded\" as const`."]
    ] },
  { rule: "event-type-names-context", branch: "a type that is not as const", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  readonly type = "notes.loaded";\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "The type of NotesLoaded is not as const, but the type keeps each class of event distinct for TypeScript, which compares classes by their shape. Write `readonly type = \"notes.loaded\" as const`."]
    ] },
  { rule: "event-type-names-context", branch: "a type that is neither readonly nor as const", files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  type = "notes.loaded";\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "The type of NotesLoaded is neither readonly nor as const, but the type keeps each class of event distinct for TypeScript, which compares classes by their shape. Write `readonly type = \"notes.loaded\" as const`."]
    ] },
  { rule: "event-type-names-context", branch: "no type", files: { "src/frontend/notes/event/NotesLoaded.ts": "\nexport class NotesLoaded {}\n" }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 2, "NotesLoaded has no type, so TypeScript cannot tell it from an event of the same shape: TypeScript compares classes by their shape. Add `readonly type = \"notes.loaded\" as const`."]
    ] },
  { rule: "event-type-names-context", branch: "a name that starts with a longer word than the context", files: { "src/frontend/notes/event/NotebookOpened.ts": 'export class NotebookOpened {\n  readonly type = "notes.book-opened" as const;\n}\n' }, expected: [
      ["src/frontend/notes/event/NotebookOpened.ts", 2, "The type of NotebookOpened is \"notes.book-opened\", but it must be \"notes.notebook-opened\": the name of its context, then the name of the event without the context, in kebab-case. Write `readonly type = \"notes.notebook-opened\" as const`."]
    ] },

  {
    rule: "messages-carry-only-data", branch: "a field that names the domain, which the constructor declares or not",
    files: { "src/frontend/notes/event/NotesLoaded.ts": 'import type { Label } from "#frontend-shared/domain/value-object/Label.js";\n\nexport class NotesLoaded {\n  readonly type = "notes.loaded" as const;\n  readonly labels: readonly Label[];\n\n  constructor(readonly first: Label["text"]) {\n    this.labels = [];\n  }\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 5, "The field labels of NotesLoaded.ts names Label, of the domain, but an event carries only data: in the frontend, only the handlers use the domain. Give labels the type of the data that it carries, and let the constructor copy into it the values of Label."],
      ["src/frontend/notes/event/NotesLoaded.ts", 7, "The field first of NotesLoaded.ts names Label, of the domain, but an event carries only data: in the frontend, only the handlers use the domain. Give first the type of the data that it carries, and let the constructor copy into it the values of Label."]
    ]
  },
  {
    rule: "messages-carry-only-data", branch: "a field without a type, which the constructor declares or not",
    files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  readonly type = "notes.loaded" as const;\n  readonly count = 0;\n\n  constructor(readonly first = "") {}\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 3, "The field count of NotesLoaded.ts declares no type, so TypeScript takes it from its value or from the constructor, which may give it an object of the domain, but an event carries only data. Declare the type of count."],
      ["src/frontend/notes/event/NotesLoaded.ts", 5, "The field first of NotesLoaded.ts declares no type, so TypeScript takes it from its value or from the constructor, which may give it an object of the domain, but an event carries only data. Declare the type of first."]
    ]
  },
  {
    rule: "messages-carry-only-data", branch: "a method, a property whose value is a function, and a getter",
    files: { "src/frontend/notes/event/NotesLoaded.ts": 'export class NotesLoaded {\n  readonly type = "notes.loaded" as const;\n  readonly format = (): string => "";\n\n  get first(): string { return ""; }\n\n  count(): number { return 0; }\n}\n' }, expected: [
      ["src/frontend/notes/event/NotesLoaded.ts", 3, "NotesLoaded.ts has the method format, but an event carries only data: in the frontend, only the handlers use the domain. Remove format, and give the event a field with the value that it gives."],
      ["src/frontend/notes/event/NotesLoaded.ts", 7, "NotesLoaded.ts has the method count, but an event carries only data: in the frontend, only the handlers use the domain. Remove count, and give the event a field with the value that it gives."],
      ["src/frontend/notes/event/NotesLoaded.ts", 5, "NotesLoaded.ts has the getter first, but an event carries only data: in the frontend, only the handlers use the domain. Remove first, and give the event a field with the value that it gives."]
    ]
  },
  {
    rule: "messages-carry-only-data", branch: "an event whose constructor copies the values of an object of the domain into its fields",
    files: { "src/frontend/notes/event/NotesLoaded.ts": 'import type { Label } from "#frontend-shared/domain/value-object/Label.js";\nimport type { NotesRequested } from "#context/event/NotesRequested.js";\n\nexport class NotesLoaded {\n  readonly type = "notes.loaded" as const;\n  readonly text: string;\n\n  constructor(label: Label, readonly requested: NotesRequested["type"], readonly at: Date) {\n    this.text = label.text;\n  }\n\n  static readonly LIMIT = 10;\n}\n' }, expected: []
  },
  {
    rule: "messages-carry-only-data", branch: "an input DTO that keeps an object of the domain, and has a getter",
    files: { "src/frontend/notes/query/list-notes/list-notes.dto.ts": 'import type { Label } from "#frontend-shared/domain/value-object/Label.js";\n\nexport class ListNotesQuery {\n  constructor(readonly label: Label) {}\n\n  get text(): string { return ""; }\n}\n' }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.dto.ts", 4, "The field label of list-notes.dto.ts names Label, of the domain, but an input DTO carries only data: in the frontend, only the handlers use the domain. Give label the type of the data that it carries, and let the constructor copy into it the values of Label."],
      ["src/frontend/notes/query/list-notes/list-notes.dto.ts", 6, "list-notes.dto.ts has the getter text, but an input DTO carries only data: in the frontend, only the handlers use the domain. Remove text, and give the input DTO a field with the value that it gives."]
    ]
  },
  { rule: "messages-carry-only-data", branch: "an event of the domain of the backend", files: { "src/backend/notes/domain/event/NoteAdded.ts": 'import type { Note } from "#context/domain/entity/Note.js";\n\nexport class NoteAdded {\n  constructor(readonly note: Note) {}\n}\n' }, expected: [] },
  {
    rule: "frontend-presentation-shape", branch: "at the root of the presentation, used by one view",
    files: {
      "src/frontend/notes/presentation/helpers.ts": "export const trim = (text: string) => text.trim();\n",
      "src/frontend/notes/presentation/view/notes-feed/notesFeed.ts": `import "#context/presentation/helpers.js";\n${project["src/frontend/notes/presentation/view/notes-feed/notesFeed.ts"]}`
    },
    expected: [
      ["src/frontend/notes/presentation/helpers.ts", undefined, "helpers.ts is at the root of the presentation, which holds only NotesFrontend.ts besides view/, component/ and store/. Move it into the folder of the view that uses it, view/notes-feed/, or into a component of component/ if several views share it."]
    ]
  },
  { rule: "frontend-presentation-shape", branch: "at the root of the presentation, used by no view", files: { "src/frontend/notes/presentation/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/frontend/notes/presentation/helpers.ts", undefined, "helpers.ts is at the root of the presentation, which holds only NotesFrontend.ts besides view/, component/ and store/. Move it into the folder of the view that uses it, or into a component of component/ if several views share it."]
    ] },
  { rule: "frontend-presentation-shape", branch: "in store/", files: { "src/frontend/notes/presentation/store/store.ts": "export default {};\n" }, expected: [
      ["src/frontend/notes/presentation/store/store.ts", undefined, "store.ts is in store/, but the store of the context is store/notesStore.ts. Rename it notesStore.ts, or move its code into the store."]
    ] },
  { rule: "frontend-presentation-shape", branch: "directly in view/", files: { "src/frontend/notes/presentation/view/NotesList.marko": "<p>Notes</p>\n" }, expected: [
      ["src/frontend/notes/presentation/view/NotesList.marko", undefined, "NotesList.marko is in view/ but in no folder of a view: view/ holds one folder each. Move it to view/notes-list/NotesList.marko."]
    ] },
  { rule: "frontend-presentation-shape", branch: "in a folder of a view that is not in kebab-case", files: { "src/frontend/notes/presentation/view/NotesList/NotesList.marko": "<p>Notes</p>\n" }, expected: [
      ["src/frontend/notes/presentation/view/NotesList/NotesList.marko", undefined, "view/NotesList/NotesList.marko is not in a folder of a view: view/ holds one folder per view, named in kebab-case. Move it to src/frontend/notes/presentation/view/notes-list/NotesList.marko."]
    ] },
  { rule: "frontend-presentation-shape", branch: "in another folder", files: { "src/frontend/notes/presentation/page/Home.marko": "<p>Notes</p>\n" }, expected: [
      ["src/frontend/notes/presentation/page/Home.marko", undefined, "page/Home.marko is in presentation/page/, but the presentation holds only view/, component/, store/ and NotesFrontend.ts, and the pages live in src/routes/_frontend/. Move a page to src/routes/_frontend/, and the rest into a view or a component."]
    ] },
  { rule: "zod-where-data-comes-in", branch: "in the backend", files: { "src/backend/notes/di.ts": `import { z } from "zod";\n${project["src/backend/notes/di.ts"]}` }, expected: [
      ["src/backend/notes/di.ts", 1, "This di.ts imports zod, but only the presentation and the infra check data with zod: the data comes in there, through a request, a file, a database or another program. Check the data where it comes in, and give di.ts typed values."]
    ] },
  { rule: "zod-where-data-comes-in", branch: "in the frontend", files: { "src/frontend/notes/di.ts": `import "zod";\n${project["src/frontend/notes/di.ts"]}` }, expected: [
      ["src/frontend/notes/di.ts", 1, "This di.ts imports zod, but only the presentation and the infra check data with zod: the data comes in there, through a request, a file, a database or another program. Check the data where it comes in, and give di.ts typed values."]
    ] },
  { rule: "zod-where-data-comes-in", branch: "in the infra of the backend", files: { [backendAdapter]: `import { z } from "zod";\n${project[backendAdapter]}` }, expected: [] },
  { rule: "zod-where-data-comes-in", branch: "in the infra of the frontend", files: { [frontendAdapter]: `import "zod";\n${project[frontendAdapter]}` }, expected: [] },
  { rule: "zod-where-data-comes-in", branch: "in a layer with a list", packages: { ...allowed, di: ["zod"] }, files: { "src/backend/notes/di.ts": `import "zod";\n${project["src/backend/notes/di.ts"]}` }, expected: [] },
  { rule: "marko-in-frontend-presentation", branch: "in the frontend", files: { [frontendAdapter]: `import "marko";\n${project[frontendAdapter]}` }, expected: [
      ["src/frontend/notes/infra/notes-gateway/http-notes-gateway.ts", 1, "The infra imports marko, but only the presentation of the frontend and the routes use Marko. Move the template into a view of src/frontend/notes/presentation/view/, and give the view its data as input."]
    ] },
  { rule: "marko-in-frontend-presentation", branch: "in the backend", files: { [backendAdapter]: `import "marko";\n${project[backendAdapter]}` }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.ts", 1, "The backend imports marko, but only the presentation of the frontend and the routes use Marko. Move the template into a view of a frontend context, which gets its data from the HTTP API of the backend."]
    ] },
  { rule: "marko-in-frontend-presentation", branch: "a view, which the rules on the layers check", files: { [frontendAdapter]: `import "#context/presentation/view/notes-block/NotesBlock.marko";\n${project[frontendAdapter]}` }, expected: [] },
  {
    rule: "dtos-sent-by-store", branch: "a DTO that the file names",
    files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'import { ListNotesQuery } from "#context/query/list-notes/list-notes.dto.js";\n\nexport const query = () => new ListNotesQuery();\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts", 1, "This file imports ListNotesQuery (src/frontend/notes/query/list-notes/list-notes.dto.js), an input DTO of the use case query/list-notes, but in the frontend only the store sends input DTOs. Publish an event of notes instead, and let src/frontend/notes/presentation/store/notesStore.ts turn it into ListNotesQuery."]
    ]
  },
  { rule: "dtos-sent-by-store", branch: "a DTO that the file does not name", files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'import "#context/query/list-notes/list-notes.dto.js";\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts", 1, "This file imports src/frontend/notes/query/list-notes/list-notes.dto.js, an input DTO of the use case query/list-notes, but in the frontend only the store sends input DTOs. Publish an event of notes instead, and let src/frontend/notes/presentation/store/notesStore.ts turn it into its DTO."]
    ] },
  {
    rule: "dtos-sent-by-store", branch: "a view that imports a handler",
    files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'import { ListNotesHandler } from "#context/query/list-notes/list-notes.handler.js";\n\nexport const load = (handler: ListNotesHandler) => handler;\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts", 1, "This file imports ListNotesHandler (src/frontend/notes/query/list-notes/list-notes.handler.js), the handler of the use case query/list-notes, but in the frontend the message bus gives each handler its DTO, which the store sends. Publish an event of notes instead, and let src/frontend/notes/presentation/store/notesStore.ts send the DTO of query/list-notes."]
    ]
  },
  {
    rule: "dtos-sent-by-store", branch: "an adapter that imports a handler",
    files: { [frontendAdapter]: `import "#context/query/list-notes/list-notes.handler.js";\n${project[frontendAdapter]}` }, expected: [
      ["src/frontend/notes/infra/notes-gateway/http-notes-gateway.ts", 1, "This file imports src/frontend/notes/query/list-notes/list-notes.handler.js, the handler of the use case query/list-notes, but in the frontend the message bus gives each handler its DTO, which the store sends. Publish an event of notes instead, and let src/frontend/notes/presentation/store/notesStore.ts send the DTO of query/list-notes."]
    ]
  },
  {
    rule: "dtos-sent-by-store", branch: "the store that imports a handler",
    files: { [store]: 'import { ListNotesHandler } from "#context/query/list-notes/list-notes.handler.js";\n\nexport default { handler: ListNotesHandler };\n' }, expected: [
      ["src/frontend/notes/presentation/store/notesStore.ts", 1, "This file imports ListNotesHandler (src/frontend/notes/query/list-notes/list-notes.handler.js), the handler of the use case query/list-notes, but in the frontend the message bus gives each handler its DTO. Send the DTO of query/list-notes to the message bus instead."]
    ]
  },
  { rule: "events-built-with-new", branch: "an event that a class gives", files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": '\nexport const requested = { type: "notes.requested" };\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts", 2, "This file builds the event \"notes.requested\" as an object literal, so nothing checks its type or its data. Build it with `new NotesRequested(…)`, from src/frontend/notes/event/NotesRequested.ts."]
    ] },
  { rule: "events-built-with-new", branch: "an event that no class gives", files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'export const refreshed = { type: "notes.refreshed" };\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts", 1, "This file builds the event \"notes.refreshed\" as an object literal, so nothing checks its type or its data. Write the class NotesRefreshed, with `readonly type = \"notes.refreshed\" as const`, in a file of its own in src/frontend/notes/event/, and build the event with `new NotesRefreshed(…)`."]
    ] },
  { rule: "views-take-own-frontend", branch: "the frontend of another context", files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko": '<button onClick() { frontendOf($global, "alerts"); }>Charger</button>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/NotesBlock.marko", 1, "This view of notes takes the frontend of alerts, but a view or a component takes only the frontend of its own context. Publish an event of notes instead, and share it as an event of shared in src/frontend/notes/context-map.ts: the context map of alerts turns it into an event of its own."]
    ] },
  { rule: "views-take-own-frontend", branch: "the frontend of shared", files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko": '<button onClick() { frontendOf($global, "shared"); }>Choisir</button>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/NotesBlock.marko", 1, "This view of notes takes the frontend of shared, but a view or a component takes only the frontend of its own context. Publish an event of notes instead, and share it as an event of shared in src/frontend/notes/context-map.ts."]
    ] },
  { rule: "views-take-own-frontend", branch: "a component of shared", files: { "src/frontend/shared/presentation/component/badge/index.marko": '<button onClick() { frontendOf($global, "notes"); }>Choisir</button>\n' }, expected: [
      ["src/frontend/shared/presentation/component/badge/index.marko", 1, "This component of shared takes the frontend of notes, but a view or a component takes only the frontend of its own context. Publish an event of shared instead: the context map of notes turns it into an event of its own."]
    ] },
  { rule: "views-take-own-frontend", branch: "the store", files: { [store]: `${project[store]}export const other = () => frontendOf($global, "alerts");\n` }, expected: [
      ["src/frontend/notes/presentation/store/notesStore.ts", 4, "This file of notes takes the frontend of alerts, but a view or a component takes only the frontend of its own context. Publish an event of notes instead, and share it as an event of shared in src/frontend/notes/context-map.ts: the context map of alerts turns it into an event of its own."]
    ] },
  {
    rule: "components-import-no-view", branch: "a component that imports a view",
    files: { "src/frontend/notes/presentation/component/note-label/NoteLabel.marko": 'import "#context/presentation/view/notes-block/NotesBlock.marko";\n\n<p>Notes</p>\n' }, expected: [
      ["src/frontend/notes/presentation/component/note-label/NoteLabel.marko", 1, "The component note-label imports src/frontend/notes/presentation/view/notes-block/NotesBlock.marko, a file of the view notes-block, but a component imports no view: the views place the components. Move what they both need into the component note-label, and let a route place the view notes-block."]
    ]
  },
  {
    rule: "views-import-no-view", branch: "a view that imports another view",
    files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import NotesBlock from "#context/presentation/view/notes-block/NotesBlock.marko";\n\n<NotesBlock/>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-count/NotesCount.marko", 1, "The view notes-count imports src/frontend/notes/presentation/view/notes-block/NotesBlock.marko, a file of the view notes-block, but a view imports nothing from another view. Move what they share into a component of src/frontend/notes/presentation/component/, and let the route place the two views side by side."]
    ]
  },

  { rule: "backend-infra-shape", branch: "an adapter not named after its port", files: { "src/backend/notes/infra/note-repository/memory.ts": "export class Memory implements NoteRepository {}\n" }, expected: [
      ["src/backend/notes/infra/note-repository/memory.ts", undefined, "memory.ts is in infra/note-repository/, but an adapter is named after its implementation and its port: {implementation}-note-repository.ts. Rename it memory-note-repository.ts."]
    ] },
  { rule: "backend-infra-shape", branch: "a test not named after its port", files: { "src/backend/notes/infra/note-repository/memory.infra.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/infra/note-repository/memory.infra.test.ts", undefined, "memory.infra.test.ts is in infra/note-repository/, but an adapter is named after its implementation and its port: {implementation}-note-repository.ts. Rename it memory-note-repository.infra.test.ts."]
    ] },
  { rule: "backend-infra-shape", branch: "an adapter named after its port only", files: { "src/backend/notes/infra/note-repository/note-repository.ts": "export class Repository implements NoteRepository {}\n" }, expected: [
      ["src/backend/notes/infra/note-repository/note-repository.ts", undefined, "note-repository.ts is in infra/note-repository/, but an adapter is named after its implementation and its port: {implementation}-note-repository.ts. Rename it {implementation}-note-repository.ts."]
    ] },
  { rule: "backend-infra-shape", branch: "an adapter out of the folder of its port", files: { "src/backend/notes/infra/memory.ts": 'import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class Memory implements NoteRepository {}\n' }, expected: [
      ["src/backend/notes/infra/memory.ts", undefined, "infra/memory.ts is in no folder of a port: the infra holds one folder per port, infra/{port}/. Move it into the folder of the port that it implements, src/backend/notes/infra/note-repository/."]
    ] },
  { rule: "backend-infra-shape", branch: "a file out of the folders of the ports", files: { "src/backend/notes/infra/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/backend/notes/infra/helpers.ts", undefined, "infra/helpers.ts is in no folder of a port: the infra holds one folder per port, infra/{port}/. Move it into the folder of the port that it implements."]
    ] },
  { rule: "infra-folder-implements-port", branch: "a folder without its port", files: { "src/backend/notes/infra/clock/system-clock.ts": "export class SystemClock implements Clock {}\n" }, expected: [
      ["src/backend/notes/infra/clock/system-clock.ts", undefined, "infra/clock/ is the folder of a port, but the domain has no port in domain/port/clock/. Write the port in src/backend/notes/domain/port/clock/, or move the adapter into the folder of the port that it implements."]
    ] },
  {
    rule: "infra-folder-implements-port", branch: "an adapter of a port of another folder",
    files: { "src/backend/notes/infra/storage/file-storage.ts": 'import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class FileNoteRepository implements NoteRepository {}\n' }, expected: [
      ["src/backend/notes/infra/storage/file-storage.ts", undefined, "FileNoteRepository implements NoteRepository, but it is in infra/storage/, and the domain has no port in domain/port/storage/. Move it to src/backend/notes/infra/note-repository/."]
    ]
  },
  { rule: "adapter-implements-port", branch: "a class that implements nothing", files: { "src/backend/notes/infra/note-repository/file-note-repository.ts": "export class FileNoteRepository {}\n" }, expected: [
      ["src/backend/notes/infra/note-repository/file-note-repository.ts", 1, "FileNoteRepository does not implement NoteRepository, the port of infra/note-repository/. Write `export class FileNoteRepository implements NoteRepository`, with `import type { NoteRepository } from \"#context/domain/port/note-repository/NoteRepository.js\"`."]
    ] },
  { rule: "adapter-implements-port", branch: "a class that implements another port", files: { "src/backend/notes/infra/note-repository/file-note-repository.ts": "export class FileNoteRepository implements Storage {}\n" }, expected: [
      ["src/backend/notes/infra/note-repository/file-note-repository.ts", 1, "FileNoteRepository does not implement NoteRepository, the port of infra/note-repository/; it implements Storage. Write `export class FileNoteRepository implements NoteRepository`, with `import type { NoteRepository } from \"#context/domain/port/note-repository/NoteRepository.js\"`."]
    ] },
  {
    rule: "adapter-implements-port", branch: "the port of its folder, under another name",
    files: { "src/backend/notes/infra/note-repository/file-note-repository.ts": 'import type { NoteRepository as Notes } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class FileNoteRepository implements Notes {}\n' },
    expected: []
  },
  {
    rule: "adapter-implements-port", branch: "an interface of the same name as the port, from another module",
    files: { "src/backend/notes/infra/note-repository/file-note-repository.ts": 'interface NoteRepository {}\n\nexport class FileNoteRepository implements NoteRepository {}\n' },
    expected: [["src/backend/notes/infra/note-repository/file-note-repository.ts", 3, 'FileNoteRepository implements a NoteRepository that is not the port of infra/note-repository/, from src/backend/notes/domain/port/note-repository/NoteRepository.ts. Implement the port, with `import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js"`.']]
  },
  { rule: "adapter-implements-port", branch: "no class", files: { "src/backend/notes/infra/note-repository/file-note-repository.ts": "export const repository = {};\n" }, expected: [
      ["src/backend/notes/infra/note-repository/file-note-repository.ts", undefined, "file-note-repository.ts holds no class, but an adapter of infra/note-repository/ is a class that implements NoteRepository. Write `export class … implements NoteRepository`, with `import type { NoteRepository } from \"#context/domain/port/note-repository/NoteRepository.js\"`."]
    ] },
  { rule: "adapter-test-runs-contract", branch: "a test that runs no contract", files: { "src/backend/notes/infra/note-repository/file-note-repository.infra.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/infra/note-repository/file-note-repository.infra.test.ts", undefined, "This test does not run the contract of NoteRepository, so nothing proves that file-note-repository.ts does what every adapter of NoteRepository does. Import describeNoteRepositoryContract from \"#context/domain/port/note-repository/NoteRepository.contract.js\", and call it with a factory of the adapter."]
    ] },
  {
    rule: "adapter-test-runs-contract", branch: "a test next to its adapter",
    files: { "src/backend/notes/infra/note-repository/in-memory-note-repository.infra.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.infra.test.ts", undefined, "This test does not run the contract of NoteRepository, so nothing proves that InMemoryNoteRepository does what every adapter of NoteRepository does. Import describeNoteRepositoryContract from \"#context/domain/port/note-repository/NoteRepository.contract.js\", and call it with a factory of InMemoryNoteRepository."]
    ]
  },

  { rule: "di-defines-entries", branch: "a function declared with its name", files: { "src/backend/notes/di.ts": "export default function define() {}\n" }, expected: [] },
  { rule: "di-defines-entries", branch: "several exports", files: { "src/backend/notes/di.ts": "export const repository = 1;\nexport default () => {};\n" }, expected: [
      ["src/backend/notes/di.ts", 1, "di.ts exports 2 names (repository, default), but a di.ts has one export, the function that defines the entries of its context. Write `export default (container: Container) => { container.setAlias(Port, Adapter); }`, and nothing else."]
    ] },
  { rule: "di-defines-entries", branch: "two default exports", files: { "src/backend/notes/di.ts": "export default () => {};\nexport default () => {};\n" }, expected: [
      ["src/backend/notes/di.ts", 2, "di.ts exports 2 names (default, default), but a di.ts has one export, the function that defines the entries of its context. Write `export default (container: Container) => { container.setAlias(Port, Adapter); }`, and nothing else."]
    ] },
  { rule: "di-defines-entries", branch: "an export that is no function", files: { "src/backend/notes/di.ts": "export default [];\n" }, expected: [
      ["src/backend/notes/di.ts", 1, "di.ts exports no function, but a di.ts has one export, the function that defines the entries of its context. Write `export default (container: Container) => { container.setAlias(Port, Adapter); }`, and nothing else."]
    ] },
  { rule: "di-defines-entries", branch: "a function that the file exports by its name", files: { "src/backend/notes/di.ts": "const define = () => {};\nexport default define;\n" }, expected: [
      ["src/backend/notes/di.ts", 2, "di.ts exports no function, but a di.ts has one export, the function that defines the entries of its context. Write `export default (container: Container) => { container.setAlias(Port, Adapter); }`, and nothing else."]
    ] },
  { rule: "di-defines-entries", branch: "no export", files: { "src/backend/notes/di.ts": "const entries = [];\n" }, expected: [
      ["src/backend/notes/di.ts", undefined, "di.ts exports no function, but a di.ts has one export, the function that defines the entries of its context. Write `export default (container: Container) => { container.setAlias(Port, Adapter); }`, and nothing else."]
    ] },
  { rule: "di-defines-entries", branch: "a di.ts of the frontend that exports a list", files: { "src/frontend/notes/di.ts": "export default [];\n" }, expected: [
      ["src/frontend/notes/di.ts", 1, "di.ts exports no function, but a di.ts has one export, the function that defines the entries of its context. Write `export default (container: Container) => { container.setAlias(Port, Adapter); }`, and nothing else."]
    ] },
  { rule: "di-defines-own-keys", branch: "a key of the kernel", files: { "src/backend/notes/di.ts": `${REPORT_ERROR}\nexport default (container: Container) => {\n  container.setValue(ReportError, () => {});\n};\n` }, expected: [
      ["src/backend/notes/di.ts", 5, "The di.ts of notes defines ReportError, a key of CAITS, but the di.ts of a context defines only the keys of its context: one container serves the whole backend, so this entry would hold for every context. Define ReportError in src/backend/shared/di.ts, which defines the keys of shared, of CAITS and of the packages."]
    ] },
  { rule: "di-defines-own-keys", branch: "a key of the context shared, under another name, in an environment", files: { "src/backend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\nimport { Clock as SharedClock } from "#shared/domain/port/clock/Clock.js";\n\nexport default (container: Container) => {\n  container.inEnvironment("test", container => {\n    container.setLazy(SharedClock, () => new Date());\n  });\n};\n' }, expected: [
      ["src/backend/notes/di.ts", 6, "The di.ts of notes defines SharedClock, a key of src/backend/shared, but the di.ts of a context defines only the keys of its context: one container serves the whole backend, so this entry would hold for every context. Define SharedClock in src/backend/shared/di.ts, which defines the keys of shared, of CAITS and of the packages."]
    ] },
  { rule: "di-defines-own-keys", branch: "a key of a package", files: { "src/backend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\nimport { Pool } from "pg";\n\nexport default (container: Container) => {\n  container.setDynamic(Pool, () => new Pool());\n};\n' }, expected: [
      ["src/backend/notes/di.ts", 5, "The di.ts of notes defines Pool, a key of the package pg, but the di.ts of a context defines only the keys of its context: one container serves the whole backend, so this entry would hold for every context. Define Pool in src/backend/shared/di.ts, which defines the keys of shared, of CAITS and of the packages."]
    ] },
  { rule: "di-defines-own-keys", branch: "an alias to a key of another module", files: { "src/backend/notes/di.ts": `${REPORT_ERROR}import { NoteRepository } from "./domain/port/note-repository/NoteRepository.js";\n\nexport default (container: Container) => {\n  container.setAlias(NoteRepository, ReportError);\n};\n` }, expected: [] },
  { rule: "di-defines-own-keys", branch: "a key that is not a name", files: { "src/backend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\n\nexport default (container: Container) => {\n  for (const key of keys) container.setAlias(keys[0], key);\n};\n' }, expected: [
      ["src/backend/notes/di.ts", 4, "setAlias takes the key `keys[0]`, which is not a name that di.ts imports, so nothing says whose key it is. Give setAlias the key by the name that di.ts imports it under: a port or a class of src/backend/notes."]
    ] },
  { rule: "di-defines-own-keys", branch: "a key that the file does not import", files: { "src/backend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\n\nexport default (container: Container) => {\n  for (const key of keys) container.setValue(key, 1);\n};\n' }, expected: [
      ["src/backend/notes/di.ts", 4, "setValue takes the key `key`, which is not a name that di.ts imports, so nothing says whose key it is. Give setValue the key by the name that di.ts imports it under: a port or a class of src/backend/notes."]
    ] },
  { rule: "di-defines-own-keys", branch: "a call without a key, which TypeScript refuses", files: { "src/backend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\n\nexport default (container: Container) => {\n  container.setValue();\n};\n' }, expected: [] },
  { rule: "di-defines-own-keys", branch: "another method of the container", files: { "src/backend/notes/di.ts": `${REPORT_ERROR}\nexport default (container: Container) => {\n  container.get(ReportError);\n};\n` }, expected: [] },
  { rule: "di-defines-own-keys", branch: "the di.ts of shared, which defines the keys of the kernel", files: { "src/backend/shared/di.ts": `${REPORT_ERROR}\nexport default (container: Container) => {\n  container.setValue(ReportError, () => {});\n};\n` }, expected: [] },
  { rule: "di-defines-own-keys", branch: "a key of the kernel in a di.ts of the frontend", files: { "src/frontend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\nimport { Fetcher } from "@ingenioz-it/caits/di/Fetcher";\n\nexport default (container: Container) => {\n  container.setValue(Fetcher, fetch);\n};\n' }, expected: [
      ["src/frontend/notes/di.ts", 5, "The di.ts of notes defines Fetcher, a key of CAITS, but the di.ts of a context defines only the keys of its context: one container serves the whole page, so this entry would hold for every context of the page. Define Fetcher in src/frontend/shared/di.ts, which defines the keys of shared, of CAITS and of the packages."]
    ] },
  { rule: "di-defines-own-keys", branch: "a key that the di.ts of the frontend does not import", files: { "src/frontend/notes/di.ts": 'import type { Container } from "@ingenioz-it/caits/di/Container";\n\nexport default (container: Container) => {\n  for (const key of keys) container.setValue(key, 1);\n};\n' }, expected: [
      ["src/frontend/notes/di.ts", 4, "setValue takes the key `key`, which is not a name that di.ts imports, so nothing says whose key it is. Give setValue the key by the name that di.ts imports it under: a port or a class of src/frontend/notes."]
    ] },
  { rule: "di-read-by-kernel", branch: "a handler that imports the di.ts", files: { [handler]: 'import "#context/di.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports src/backend/notes/di.js, the di.ts of notes, but only CAITS reads a di.ts. Depend on the port that it needs instead: CAITS gives it the adapter that di.ts defines."]
    ] },

  { rule: "sides-hold-contexts", branch: "another file of the backend", files: { "src/backend/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/backend/helpers.ts", undefined, "helpers.ts is in src/backend but in no context: src/backend holds only its contexts. Move it into the context that it belongs to, such as src/backend/notes/ or src/backend/shared/."]
    ] },
  { rule: "sides-hold-contexts", branch: "a file of the frontend", files: { "src/frontend/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/frontend/helpers.ts", undefined, "helpers.ts is in src/frontend but in no context: src/frontend holds only its contexts. Move it into the context that it belongs to, such as src/frontend/notes/ or src/frontend/shared/."]
    ] },
  { rule: "sides-hold-contexts", branch: "a file of src out of the sides and the routes", files: { "src/lib/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/lib/helpers.ts", undefined, "src/lib/helpers.ts is out of src/backend, src/frontend and src/routes, but src holds only the two sides, with their contexts, and the routes: no rule knows a file elsewhere. Move it into the context that it belongs to, such as src/backend/notes/ or src/backend/shared/ or src/frontend/notes/ or src/frontend/shared/."]
    ] },
  { rule: "sides-hold-contexts", branch: "a file at the root of src", files: { "src/index.ts": "export const start = () => null;\n" }, expected: [
      ["src/index.ts", undefined, "src/index.ts is out of src/backend, src/frontend and src/routes, but src holds only the two sides, with their contexts, and the routes: no rule knows a file elsewhere. Move it into the context that it belongs to, such as src/backend/notes/ or src/backend/shared/ or src/frontend/notes/ or src/frontend/shared/."]
    ] },
  { rule: "sides-hold-contexts", branch: "a template of src out of the sides and the routes", files: { "src/tags/evil.marko": "<p>Evil</p>\n" }, expected: [
      ["src/tags/evil.marko", undefined, "src/tags/evil.marko is out of src/backend, src/frontend and src/routes, but src holds only the two sides, with their contexts, and the routes: no rule knows a file elsewhere. A template that the views of several contexts place is a component of src/frontend/shared/presentation/component/, which they place by its tag; one that only the pages place goes in src/routes/_frontend/component/."]
    ] },
  { rule: "context-content", branch: "a file in no folder of a backend context", files: { "src/backend/notes/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/backend/notes/helpers.ts", undefined, "helpers.ts is in no folder of its context: a context of the backend holds domain/, infra/, command/ and query/, with di.ts, context-map.ts and presentation/error-responses.ts. Move its code into the domain if it holds business rules, into the use case that needs it, or into infra/, behind a port, if it talks to the outside world."]
    ] },
  { rule: "context-content", branch: "another file in the presentation of a backend context", files: { "src/backend/notes/presentation/issues.ts": "export const issuesOf = () => [];\n" }, expected: [
      ["src/backend/notes/presentation/issues.ts", undefined, "presentation/issues.ts is in presentation/, but the presentation of a backend context holds only error-responses.ts, the error responses of its controllers: a controller lives in its use case. Move a controller into the folder of its use case, in command/ or query/, and other code into the controller that needs it."]
    ] },
  { rule: "context-content", branch: "error responses at the root of a backend context", files: { "src/backend/notes/error-responses.ts": "export default [];\n" }, expected: [
      ["src/backend/notes/error-responses.ts", undefined, "error-responses.ts is in no folder of its context: a context of the backend holds domain/, infra/, command/ and query/, with di.ts, context-map.ts and presentation/error-responses.ts. Move its code into the domain if it holds business rules, into the use case that needs it, or into infra/, behind a port, if it talks to the outside world."]
    ] },
  { rule: "context-content", branch: "a file in no folder of a frontend context", files: { "src/frontend/notes/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/frontend/notes/helpers.ts", undefined, "helpers.ts is in no folder of its context: a context of the frontend holds domain/, infra/, command/, query/, event/ and presentation/, with di.ts and context-map.ts. Move its code into the domain if it holds business rules, into the use case that needs it, or into infra/, behind a port, if it talks to the outside world."]
    ] },
  { rule: "context-map-translates-shared", branch: "a frontend map that imports a handler", files: { "src/frontend/notes/context-map.ts": 'import "#context/query/list-notes/list-notes.handler.js";\n\nexport default [];\n' }, expected: [
      ["src/frontend/notes/context-map.ts", 1, "The context map imports src/frontend/notes/query/list-notes/list-notes.handler.js, a handler, but a context map of the frontend only translates: it imports events and the values of the domain. Give an event of notes from the line instead: the store and the handlers hear it."]
    ] },
  { rule: "context-map-translates-shared", branch: "a backend map that imports a handler", files: { [contextMap]: `import "#context/command/add-note/add-note.handler.js";\n${project[contextMap]}` }, expected: [
      ["src/backend/notes/context-map.ts", 1, "The context map imports src/backend/notes/command/add-note/add-note.handler.js, a handler, but a context map only translates: it imports events, the input DTOs of its context, and the values of the domain. Import the input DTO from src/backend/notes/command/add-note/add-note.dto.js instead, and give it from the line: CAITS sends it to the handler."]
    ] },
  { rule: "context-map-translates-shared", branch: "a backend map that imports an adapter", files: { [contextMap]: `import "#context/infra/note-repository/in-memory-note-repository.js";\n${project[contextMap]}` }, expected: [
      ["src/backend/notes/context-map.ts", 1, "The context map imports src/backend/notes/infra/note-repository/in-memory-note-repository.js, an adapter, but a context map only translates: it imports events, the input DTOs of its context, and the values of the domain. Remove the import, and give an event or an input DTO from the line."]
    ] },
  {
    rule: "context-map-holds-lines", branch: "its lines by name",
    files: { "src/frontend/notes/context-map.ts": 'import { when } from "@ingenioz-it/caits/messaging/FrontendContextMap";\nimport { LabelChosen } from "#frontend-shared/event/LabelChosen.js";\nimport { NotesRequested } from "#context/event/NotesRequested.js";\n\nexport const lines = [when(LabelChosen, () => [new NotesRequested()])];\n' },
    expected: [
      ["src/frontend/notes/context-map.ts", 5, "The context map exports its lines by name, lines, but a context map has one export, the list of its lines. Write `export default [when(Event, event => […]), share(Event, event => […])]`, and nothing else."]
    ]
  },
  { rule: "context-map-holds-lines", branch: "several exports", files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}\nexport const LINES = 2;\nexport default [when(LabelChosen, () => [new NotesRequested()]), share(NoteLabelChosen, () => [new LabelChosen()])];\n` }, expected: [
      ["src/frontend/notes/context-map.ts", 6, "The context map exports 2 names (LINES, default), but a context map has one export, the list of its lines. Write `export default [when(Event, event => […]), share(Event, event => […])]`, and nothing else."]
    ] },
  { rule: "context-map-holds-lines", branch: "no export", files: { "src/frontend/notes/context-map.ts": FRONTEND_MAP_IMPORTS }, expected: [
      ["src/frontend/notes/context-map.ts", undefined, "The context map exports nothing, but a context map has one export, the list of its lines. Write `export default [when(Event, event => […]), share(Event, event => […])]`, and nothing else."]
    ] },
  { rule: "context-map-holds-lines", branch: "a default that is not a list", files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}\nexport default {};\n` }, expected: [
      ["src/frontend/notes/context-map.ts", 6, "The context map exports a default that is not a list, but a context map has one export, the list of its lines. Write `export default [when(Event, event => […]), share(Event, event => […])]`, and nothing else."]
    ] },
  { rule: "context-map-holds-lines", branch: "an item that is not a line", files: { [contextMap]: `${project[contextMap].replace("export default [", "export default [...[], ")}` }, expected: [
      ["src/backend/notes/context-map.ts", 7, "The item `...[]` is not a line: each line of a context map of the backend is made with when(…), share(…) or react(…). Write it `when(SharedEvent, event => […])` to hear an event of shared, `share(OwnEvent, event => […])` to share an event of notes, or `react(OwnEvent, event => […])` to react to it in notes."]
    ] },
  { rule: "context-map-holds-lines", branch: "when and share of the other side", files: { [contextMap]: `${FRONTEND_MAP_IMPORTS}\nexport default [];\n` }, expected: [
      ["src/backend/notes/context-map.ts", 1, "The context map takes share from @ingenioz-it/caits/messaging/FrontendContextMap, but a context map of the backend takes it from @ingenioz-it/caits/messaging/ContextMap. Import share from @ingenioz-it/caits/messaging/ContextMap."],
      ["src/backend/notes/context-map.ts", 1, "The context map takes when from @ingenioz-it/caits/messaging/FrontendContextMap, but a context map of the backend takes it from @ingenioz-it/caits/messaging/ContextMap. Import when from @ingenioz-it/caits/messaging/ContextMap."]
    ] },
  {
    rule: "context-map-line-direction", branch: "the lines of the backend that go the wrong way",
    files: { [contextMap]: `${BACKEND_MAP_IMPORTS}\nexport default [\n  when(NoteAdded, () => [new AddNoteCommand()]),\n  share(NotePosted, () => [new UserJoined()]),\n  share(NoteAdded, () => [new AddNoteCommand()]),\n  when(UserJoined, () => [new NotePosted()])\n];\n` },
    expected: [
      ["src/backend/notes/context-map.ts", 8, "The line `when(NoteAdded, …)` starts from NoteAdded, an event of notes, but when(…) hears an event of shared, from the shared bus: this line never runs. Write it `share(NoteAdded, …)` to share it, or hear an event of src/backend/shared/domain/event/."],
      ["src/backend/notes/context-map.ts", 9, "The line `share(NotePosted, …)` starts from NotePosted, an event of shared, but share(…) starts from an event of notes: this line never runs. Write it `when(NotePosted, …)` to react to NotePosted, or start it from an event of src/backend/notes/domain/event/."],
      ["src/backend/notes/context-map.ts", 10, "The line `share(NoteAdded, …)` gives AddNoteCommand, which is not an event of shared, but share(…) gives events of shared. Give an event of src/backend/shared/domain/event/ instead."],
      ["src/backend/notes/context-map.ts", 11, "The line `when(UserJoined, …)` gives NotePosted, which is not an input DTO of notes, but when(…) gives what its context reacts to. Give an input DTO of src/backend/notes/command/ or src/backend/notes/query/ instead."]
    ]
  },
  {
    rule: "context-map-line-direction", branch: "a line of the frontend that gives an event of shared",
    files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}\nexport default [when(LabelChosen, () => [new LabelChosen()]), share(NoteLabelChosen, () => [new LabelChosen()])];\n` }, expected: [
      ["src/frontend/notes/context-map.ts", 6, "The line `when(LabelChosen, …)` gives LabelChosen, which is not an event of notes, but when(…) gives what its context reacts to. Give an event of src/frontend/notes/event/ instead."]
    ]
  },
  {
    rule: "context-map-line-direction", branch: "lines whose event is no event",
    files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}import { Label } from "#frontend-shared/domain/value-object/Label.js";\n\nexport default [when(Label, () => []), share(Label, () => [])];\n` }, expected: [
      ["src/frontend/notes/context-map.ts", 7, "The line `when(Label, …)` starts from Label, which is not an event of shared: this line never runs. Hear an event of src/frontend/shared/event/."],
      ["src/frontend/notes/context-map.ts", 7, "The line `share(Label, …)` starts from Label, which is not an event of notes: this line never runs. Start it from an event of src/frontend/notes/event/."]
    ]
  },
  {
    rule: "context-maps-without-cycle", branch: "a cycle in one map",
    files: { "src/frontend/notes/context-map.ts": `${FRONTEND_MAP_IMPORTS}\nexport default [\n  when(LabelChosen, () => [new NoteLabelChosen()]),\n  share(NoteLabelChosen, () => [new LabelChosen()])\n];\n` }, expected: [
      ["src/frontend/notes/context-map.ts", 7, "The context maps of the frontend make a cycle of events, NoteLabelChosen → LabelChosen → NoteLabelChosen, which the buses would carry without end, and the page would stop. Remove one of its lines: NoteLabelChosen → LabelChosen in src/frontend/notes/context-map.ts, or LabelChosen → NoteLabelChosen in src/frontend/notes/context-map.ts."]
    ]
  },
  { rule: "shared-events-in-map", branch: "a handler of the backend", files: { [handler]: 'import { NotePosted } from "#shared/domain/event/NotePosted.js";\n\nexport class AddNoteHandler { execute() { return new AddNoteOutput(new NotePosted()); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports NotePosted (src/backend/shared/domain/event/NotePosted.js), an event of shared, but in a context other than shared only the context map names the events of shared. Publish an event of notes instead, in src/backend/notes/domain/event/, and share it as NotePosted in src/backend/notes/context-map.ts."]
    ] },
  { rule: "shared-events-in-map", branch: "a handler of the frontend", files: { "src/frontend/notes/query/list-notes/list-notes.handler.ts": 'import "#frontend-shared/event/LabelChosen.js";\n\nexport class ListNotesHandler {}\n' }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.handler.ts", 1, "This file imports src/frontend/shared/event/LabelChosen.js, an event of shared, but in a context other than shared only the context map names the events of shared. Publish an event of notes instead, in src/frontend/notes/event/, and share it as an event of shared in src/frontend/notes/context-map.ts."]
    ] },
  { rule: "shared-hears-no-context", branch: "a context map of shared", files: { "src/frontend/shared/context-map.ts": "export default [];\n" }, expected: [
      ["src/frontend/shared/context-map.ts", undefined, "The context shared has a context map, but shared hears no other context: its events are on the shared bus already, and the contexts hear them. Remove this file, and move each of its lines into the context map of the context that reacts."]
    ] },
  { rule: "context-has-di", branch: "a context without a port", files: { "src/backend/alerts/domain/event/AlertRaised.ts": "export class AlertRaised {}\n" }, expected: [
      ["src/backend/alerts", undefined, "src/backend/alerts is a context, but it has no di.ts, so CAITS does not find it. Write src/backend/alerts/di.ts with its entries: `export default (container: Container) => {}`."]
    ] },
  {
    rule: "context-has-di", branch: "a context with a port and its adapter",
    files: {
      "src/backend/alerts/domain/port/alert-sender/AlertSender.ts": "export interface AlertSender { send(): void }\n",
      "src/backend/alerts/infra/alert-sender/email-alert-sender.ts": "export class EmailAlertSender implements AlertSender { send() {} }\n"
    },
    expected: [
      ["src/backend/alerts", undefined, "src/backend/alerts is a context, but it has no di.ts, so CAITS does not find it. Write src/backend/alerts/di.ts with its entries: `export default (container: Container) => { container.setAlias(AlertSender, EmailAlertSender); }`."]
    ]
  },
  {
    rule: "context-has-di", branch: "a context of the frontend with a port and its adapter",
    files: {
      "src/frontend/alerts/domain/port/alerts-gateway/AlertsGateway.ts": "export interface AlertsGateway { list(): void }\n",
      "src/frontend/alerts/infra/alerts-gateway/http-alerts-gateway.ts": "export class HttpAlertsGateway implements AlertsGateway { list() {} }\n"
    },
    expected: [
      ["src/frontend/alerts", undefined, "src/frontend/alerts is a context, but it has no di.ts, so CAITS does not find it. Write src/frontend/alerts/di.ts with its entries: `export default (container: Container) => { container.setAlias(AlertsGateway, HttpAlertsGateway); }`."]
    ]
  },
  { rule: "shared-components-are-tags", branch: "a component without index.marko, with one template", files: { "src/frontend/shared/presentation/component/chip/Chip.marko": "<span>Chip</span>\n" }, expected: [
      ["src/frontend/shared/presentation/component/chip", undefined, "The component chip of shared has no index.marko, but a component of the frontend context shared is a Marko tag, which its index.marko holds. Rename src/frontend/shared/presentation/component/chip/Chip.marko to index.marko."]
    ] },
  { rule: "shared-components-are-tags", branch: "a component without a template", files: { "src/frontend/shared/presentation/component/chip/chip.scss": ".chip { color: red; }\n" }, expected: [
      ["src/frontend/shared/presentation/component/chip", undefined, "The component chip of shared has no index.marko, but a component of the frontend context shared is a Marko tag, which its index.marko holds. Write src/frontend/shared/presentation/component/chip/index.marko."]
    ] },
  {
    rule: "shared-components-placed-by-tag", branch: "a view that imports a component of shared",
    files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import Badge from "#frontend-shared/presentation/component/badge/index.marko";\n\n<Badge label=input.label/>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-count/NotesCount.marko", 1, "This file imports src/frontend/shared/presentation/component/badge/index.marko, the component badge of shared, but Marko does not build an import of its file from another context. Remove the import, and place the component by its tag, `<badge>`."]
    ]
  },
  { rule: "imports-by-shortcut", branch: "a file of its context", files: { [handler]: 'import "../../domain/entity/Note.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports ../../domain/entity/Note.js, which goes up a folder: the import breaks when the file moves. Import it as #context/domain/entity/Note.js."]
    ] },
  { rule: "imports-by-shortcut", branch: "a file of shared in the backend", files: { [entity]: 'import "../../../shared/domain/value-object/Text.js";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "This file imports ../../../shared/domain/value-object/Text.js, which goes up a folder: the import breaks when the file moves. Import it as #shared/domain/value-object/Text.js."]
    ] },
  { rule: "imports-by-shortcut", branch: "a file of shared in the frontend", files: { "src/frontend/notes/presentation/NotesFrontend.ts": 'import "../../shared/event/LabelChosen.js";\n\nexport type NotesFrontend = { events: object };\n' }, expected: [
      ["src/frontend/notes/presentation/NotesFrontend.ts", 1, "This file imports ../../shared/event/LabelChosen.js, which goes up a folder: the import breaks when the file moves. Import it as #frontend-shared/event/LabelChosen.js."]
    ] },
  { rule: "imports-by-shortcut", branch: "a route", files: { "src/routes/_frontend/+page.marko": 'import NotesBlock from "../../frontend/notes/presentation/view/notes-block/NotesBlock.marko";\n\n<main><${NotesBlock}/></main>\n' }, expected: [
      ["src/routes/_frontend/+page.marko", 1, "This file imports ../../frontend/notes/presentation/view/notes-block/NotesBlock.marko, which goes up a folder: the import breaks when the file moves. Import it as #frontend/notes/presentation/view/notes-block/NotesBlock.marko."]
    ] },
  { rule: "imports-by-shortcut", branch: "a file that no shortcut leads to", files: { [handler]: 'import "../../../../../test/support/notes.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports ../../../../../test/support/notes.js, which goes up a folder: the import breaks when the file moves. Use #context/ in a context, #shared/ or #frontend-shared/ for shared, and #backend/ or #frontend/ in a route."]
    ] },
  { rule: "imports-by-shortcut", branch: "a stylesheet", files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.scss": '\n@use "../../../../../routes/_frontend/style/theme";\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/NotesBlock.scss", 2, "This stylesheet loads ../../../../../routes/_frontend/style/theme, which goes up a folder, but a stylesheet loads only the files of its folder: Sass reads # as the start of a fragment. Read the values of the theme as CSS variables instead."]
    ] },
  { rule: "imports-by-shortcut", branch: "a <style> block of a template", files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": '<style.scss>\n  @use "../../../../../routes/_frontend/style/theme";\n</style>\n<p>Notes</p>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-count/NotesCount.marko", 2, "This stylesheet loads ../../../../../routes/_frontend/style/theme, which goes up a folder, but a stylesheet loads only the files of its folder: Sass reads # as the start of a fragment. Read the values of the theme as CSS variables instead."]
    ] },
  { rule: "imports-by-shortcut", branch: "a shortcut that neither CAITS nor the package.json of the project gives", files: { [backendAdapter]: `import "#users/domain/entity/User.js";\n${project[backendAdapter]}` }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.ts", 1, "This file imports #users/domain/entity/User.js by the shortcut #users/, which neither CAITS nor the imports of package.json give, so no rule knows the file that it imports. Use #context/, #shared/ or #frontend-shared/ in a context, #backend/ or #frontend/ in a route, or give #users/ in the imports of package.json."]
    ] },
  { rule: "imports-by-shortcut", branch: "#context/ out of a context", files: { [backendRoute]: 'import "#context/command/add-note/add-note.http.controller.js";\n' }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 1, "This file imports #context/command/add-note/add-note.http.controller.js, but #context/ leads to the context of its file, and this file is in no context, so no rule knows the file that it imports. Use #backend/ or #frontend/ in a route."]
    ] },
  { rule: "contexts-isolated", branch: "a handler of the backend", files: { [handler]: 'import "#backend/alerts/domain/event/AlertRaised.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The context notes imports src/backend/alerts/domain/event/AlertRaised.js, a file of the context alerts, but a context never imports another context. Publish an event of notes, share it as an event of shared in src/backend/notes/context-map.ts, and turn it into an input of alerts in src/backend/alerts/context-map.ts."]
    ] },
  { rule: "contexts-isolated", branch: "a handler of the frontend", files: { "src/frontend/notes/query/list-notes/list-notes.handler.ts": 'import "#frontend/alerts/event/AlertRaised.js";\n\nexport class ListNotesHandler {}\n' }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.handler.ts", 1, "The context notes imports src/frontend/alerts/event/AlertRaised.js, a file of the context alerts, but a context never imports another context. Publish an event of notes, share it as an event of shared in src/frontend/notes/context-map.ts, and turn it into an event of alerts in src/frontend/alerts/context-map.ts."]
    ] },
  { rule: "contexts-isolated", branch: "a view that imports a view of another context", files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import "#frontend/alerts/presentation/view/alert-list/AlertList.marko";\n\n<p>Notes</p>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-count/NotesCount.marko", 1, "The view notes-count of notes imports src/frontend/alerts/presentation/view/alert-list/AlertList.marko, a view of alerts, but a context never imports another context. Let the route place the two views side by side."]
    ] },
  { rule: "contexts-isolated", branch: "the context shared", files: { "src/backend/shared/domain/event/UserJoined.ts": 'import "#backend/notes/domain/entity/Note.js";\n\nexport class UserJoined {}\n' }, expected: [
      ["src/backend/shared/domain/event/UserJoined.ts", 1, "The context shared imports src/backend/notes/domain/entity/Note.js, a file of the context notes, but a context never imports another context. Publish an event of shared: the context map of notes turns it into an input of its own."]
    ] },
  { rule: "test-names-its-layer", branch: "a test of the domain without its layer", files: { "src/backend/notes/domain/entity/Note.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/domain/entity/Note.test.ts", undefined, "Note.test.ts is a test of the domain, in domain/, but its name does not say the layer that it tests. Rename it Note.domain.test.ts."]
    ] },
  { rule: "test-names-its-layer", branch: "a test of the infra that says another layer", files: { "src/backend/notes/infra/note-repository/in-memory-note-repository.application.test.ts": "test();\n" }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.application.test.ts", undefined, "in-memory-note-repository.application.test.ts is a test of the infra, in infra/, but its name says that it tests the application. Rename it in-memory-note-repository.infra.test.ts."]
    ] },
  { rule: "test-names-its-layer", branch: "a test of a component with a word that is no layer", files: { "src/frontend/notes/presentation/component/note-label/noteLabel.unit.test.ts": "test();\n" }, expected: [
      ["src/frontend/notes/presentation/component/note-label/noteLabel.unit.test.ts", undefined, "noteLabel.unit.test.ts is a test of the presentation, in presentation/, but its name does not say the layer that it tests. Rename it noteLabel.unit.presentation.test.ts."]
    ] },
  { rule: "test-names-its-layer", branch: "a test of a use case, which the rules of the use cases name", files: { "src/backend/notes/command/add-note/add-note.test.ts": "test();\n" }, expected: [] },
  { rule: "test-names-its-layer", branch: "a test in test/, which no command runs", files: { "test/helpers/notes.test.ts": "test();\n", "test/e2e/notes.spec.ts": "test();\n" }, expected: [
      ["test/helpers/notes.test.ts", undefined, "notes.test.ts is a test in test/, but no command runs it: test/ holds the end-to-end tests, test/e2e/{name}.spec.ts, and the fakes that they run. Move it into the context that it tests, with the name of its layer, as {name}.domain.test.ts."]
    ] },
  { rule: "tests-in-one-context", branch: "a test of a context", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'import { RaiseCommand } from "#backend/alerts/command/raise/raise.dto.js";\n\ntest(() => new RaiseCommand());\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "This test of backend/notes reads backend/alerts, but a test reads only its context and shared: each context is tested alone. Split it: test in backend/notes what its context map shares, and in backend/alerts what its context map does with that event of shared."]
    ] },
  {
    rule: "tests-in-one-context", branch: "a test out of src of two contexts",
    files: { "test/e2e/notes.spec.ts": 'import { AddNoteCommand } from "#backend/notes/command/add-note/add-note.dto.js";\nimport { RaiseCommand } from "#backend/alerts/command/raise/raise.dto.js";\n\ntest(() => [AddNoteCommand, RaiseCommand]);\n' },
    expected: [
      ["test/e2e/notes.spec.ts", 2, "This test reads backend/notes and backend/alerts, but a test outside the contexts reads one context at most, and the context shared of its side. Split it into one test per context."]
    ]
  },
  { rule: "sides-apart", branch: "the frontend imports the backend", files: { [store]: 'import { AddNoteCommand } from "#backend/notes/command/add-note/add-note.dto.js";\n\nexport default { send: () => new AddNoteCommand() };\n' }, expected: [
      ["src/frontend/notes/presentation/store/notesStore.ts", 1, "The frontend imports src/backend/notes/command/add-note/add-note.dto.js, a file of the backend, but the frontend and the backend are two projects, which talk only through the HTTP API. Declare what the frontend needs in src/frontend/notes, and call the API through an adapter of src/frontend/notes/infra/, behind a port."]
    ] },
  { rule: "sides-apart", branch: "the backend imports the frontend", files: { [handler]: 'import "#frontend/notes/event/NotesRequested.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The backend imports src/frontend/notes/event/NotesRequested.js, a file of the frontend, but the frontend and the backend are two projects, which talk only through the HTTP API. Declare what the backend needs in src/backend/notes."]
    ] },
  { rule: "domain-imports-no-application", branch: "an input DTO", files: { [entity]: 'import { AddNoteCommand } from "#context/command/add-note/add-note.dto.js";\n\nexport class Note { command?: AddNoteCommand; }\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer must not import the application layer (src/backend/notes/command/add-note/add-note.dto.js): the use cases depend on the domain, not the other way. Let the handler read the DTO, and give Note the values it needs."]
    ] },
  { rule: "domain-imports-no-application", branch: "an event of its frontend context, a fact of the domain", files: { "src/frontend/notes/domain/entity/Note.ts": 'import type { NotesLoaded } from "#context/event/NotesLoaded.js";\n\nexport class Note { loaded?: NotesLoaded; }\n' }, expected: [] },
  { rule: "domain-imports-no-presentation", branch: "a controller", files: { [entity]: 'import "#context/command/add-note/add-note.http.controller.js";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer must not import the presentation layer (src/backend/notes/command/add-note/add-note.http.controller.js): the presentation reads the domain, not the other way. Move what the domain needs into src/backend/notes/domain/."]
    ] },
  { rule: "domain-imports-no-infra", branch: "an adapter", files: { [entity]: 'import "#context/infra/note-repository/in-memory-note-repository.js";\n\nexport class Note {}\n' }, expected: [
      ["src/backend/notes/domain/entity/Note.ts", 1, "The domain layer must not import the infra layer (src/backend/notes/infra/note-repository/in-memory-note-repository.js): the domain declares what it needs, and the infra implements it. Declare it as a port in src/backend/notes/domain/port/, and let a handler call the port and give the result to Note."]
    ] },
  { rule: "application-imports-no-presentation", branch: "a handler of the backend", files: { [handler]: 'import "./add-note.http.controller.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer must not import the presentation layer (src/backend/notes/command/add-note/add-note.http.controller.js): the controller sends the use case its DTO, not the other way. Move what the handler needs into add-note.dto.ts, or into src/backend/notes/domain/."]
    ] },
  { rule: "application-imports-no-presentation", branch: "a handler of the frontend", files: { "src/frontend/notes/query/list-notes/list-notes.handler.ts": 'import "#context/presentation/store/notesStore.js";\n\nexport class ListNotesHandler {}\n' }, expected: [
      ["src/frontend/notes/query/list-notes/list-notes.handler.ts", 1, "The application layer must not import the presentation layer (src/frontend/notes/presentation/store/notesStore.js): the store and the views hear the use cases through events. Publish an event of notes instead, and let the store or the view hear it."]
    ] },
  { rule: "application-imports-no-presentation", branch: "a file of the application out of a use case", files: { "src/backend/notes/command/helpers.ts": 'import "#context/command/add-note/add-note.http.controller.js";\n\nexport const trim = (text: string) => text.trim();\n' }, expected: [
      ["src/backend/notes/command/helpers.ts", 1, "The application layer must not import the presentation layer (src/backend/notes/command/add-note/add-note.http.controller.js): the controller sends the use case its DTO, not the other way. Move what it needs into src/backend/notes/domain/."]
    ] },
  { rule: "application-imports-no-infra", branch: "an adapter in the folder of its port", files: { [handler]: 'import "#context/infra/note-repository/in-memory-note-repository.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer must not import the infra layer (src/backend/notes/infra/note-repository/in-memory-note-repository.js). Depend on its port, NoteRepository (src/backend/notes/domain/port/note-repository/NoteRepository.ts), instead, and give the port its adapter in src/backend/notes/di.ts."]
    ] },
  { rule: "application-imports-no-infra", branch: "a file of the infra out of the folders of the ports", files: { [handler]: 'import "#context/infra/helpers.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application layer must not import the infra layer (src/backend/notes/infra/helpers.js). Depend on its port in domain/port/ instead, and give the port its adapter in src/backend/notes/di.ts."]
    ] },
  { rule: "presentation-imports-only-events-of-domain", branch: "the store of the frontend", files: { [store]: `import type { Label } from "#frontend-shared/domain/value-object/Label.js";\n${project[store]}` }, expected: [
      ["src/frontend/notes/presentation/store/notesStore.ts", 1, "The presentation layer must not import a file of domain/ (src/frontend/shared/domain/value-object/Label.js): in the frontend, of the domain, the presentation imports only the events, in event/. Let the store send the DTO of a use case with the state that the use case needs, let its handler build the objects of the domain and let them decide, and let it publish the result in its events."]
    ] },
  { rule: "presentation-imports-only-events-of-domain", branch: "a controller of the backend, which reads the domain", files: { [controller]: `import "#context/domain/entity/Note.js";\n${project[controller]}` }, expected: [] },
  { rule: "presentation-imports-only-events-of-domain", branch: "the domain of another context: contexts-isolated says it", files: { [store]: `import "#frontend/alerts/domain/value-object/Level.js";\n${project[store]}` }, expected: [] },
  {
    rule: "presentation-imports-the-events-it-publishes", branch: "a presenter that names an event that a handler publishes",
    files: { "src/frontend/notes/presentation/view/notes-block/presentNotesBlock.ts": 'import type { NotesLoaded } from "#context/event/NotesLoaded.js";\n\nexport const countOf = (loaded: NotesLoaded) => loaded.count;\n', ...RESULT }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/presentNotesBlock.ts", 1, "This file imports NotesLoaded (src/frontend/notes/event/NotesLoaded.js), which src/frontend/notes/query/list-notes/list-notes.handler.ts publishes, but only the store imports an event that a handler publishes: it copies its data into its state. To show these data, read the state of src/frontend/notes/presentation/store/notesStore.ts. To tell what the person did, publish an event that no handler publishes: give the view an event of its own, or let the handler publish its own result."]
    ]
  },
  {
    rule: "presentation-imports-the-events-it-publishes", branch: "a loader that imports an event that a handler publishes, without a name",
    files: { "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'import "#context/event/NotesLoaded.js";\n', ...RESULT }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts", 1, "This file imports src/frontend/notes/event/NotesLoaded.js, which src/frontend/notes/query/list-notes/list-notes.handler.ts publishes, but only the store imports an event that a handler publishes: it copies its data into its state. To show these data, read the state of src/frontend/notes/presentation/store/notesStore.ts. To tell what the person did, publish an event that no handler publishes: give the view an event of its own, or let the handler publish its own result."]
    ]
  },
  {
    rule: "presentation-imports-the-events-it-publishes", branch: "the store, which copies the data of the event into its state",
    files: { [store]: `import { NotesLoaded } from "#context/event/NotesLoaded.js";\n${project[store]}`, ...RESULT }, expected: []
  },
  {
    rule: "presentation-imports-the-events-it-publishes", branch: "an event of shared that a handler publishes: shared-events-in-map says it",
    files: {
      "src/frontend/notes/presentation/view/notes-block/loadNotesBlock.ts": 'import "#frontend-shared/event/LabelChosen.js";\n',
      [frontendHandler]: `import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";\n${project[frontendHandler]}`
    }, expected: []
  },
  {
    rule: "presentation-imports-the-events-it-publishes", branch: "the type that joins the events, which a handler imports too",
    files: {
      "src/frontend/notes/event/NotesEvent.ts": 'import type { NotesRequested } from "#context/event/NotesRequested.js";\n\nexport type NotesEvent = NotesRequested;\n',
      [frontendHandler]: `import type { NotesEvent } from "#context/event/NotesEvent.js";\n${project[frontendHandler]}`,
      "src/frontend/notes/presentation/NotesFrontend.ts": 'import type { NotesEvent } from "#context/event/NotesEvent.js";\n\nexport type NotesFrontend = { events: NotesEvent };\n'
    }, expected: []
  },
  { rule: "presentation-imports-no-infra", branch: "a controller", files: { [controller]: `import "#context/infra/note-repository/in-memory-note-repository.js";\n${project[controller]}` }, expected: [
      ["src/backend/notes/command/add-note/add-note.http.controller.ts", 1, "The presentation layer must not import the infra layer (src/backend/notes/infra/note-repository/in-memory-note-repository.js): a controller sends a DTO to its use case, and the handler uses the port. Send the DTO of add-note, and let src/backend/notes/command/add-note/add-note.handler.ts depend on NoteRepository (src/backend/notes/domain/port/note-repository/NoteRepository.ts); src/backend/notes/di.ts gives the port its adapter."]
    ] },
  { rule: "presentation-imports-no-infra", branch: "a file of the presentation out of a use case", files: { "src/backend/notes/presentation/helpers.ts": 'import "#context/infra/note-repository/in-memory-note-repository.js";\n\nexport const trim = (text: string) => text.trim();\n' }, expected: [
      ["src/backend/notes/presentation/helpers.ts", 1, "The presentation layer must not import the infra layer (src/backend/notes/infra/note-repository/in-memory-note-repository.js): a controller sends a DTO to its use case, and the handler uses the port. Send the DTO of its use case, and let the handler depend on NoteRepository (src/backend/notes/domain/port/note-repository/NoteRepository.ts); src/backend/notes/di.ts gives the port its adapter."]
    ] },
  {
    rule: "presentation-imports-no-infra", branch: "a view",
    files: { "src/frontend/notes/presentation/view/notes-feed/notesFeed.ts": `import "#context/infra/notes-gateway/http-notes-gateway.js";\n${project["src/frontend/notes/presentation/view/notes-feed/notesFeed.ts"]}` }, expected: [
      ["src/frontend/notes/presentation/view/notes-feed/notesFeed.ts", 1, "The presentation layer must not import the infra layer (src/frontend/notes/infra/notes-gateway/http-notes-gateway.js): a view publishes events, and the handlers of the use cases call the ports. Publish an event of notes, let the store send the DTO of a use case, and let its handler depend on NotesGateway (src/frontend/notes/domain/port/notes-gateway/NotesGateway.ts)."]
    ]
  },
  { rule: "infra-imports-no-presentation", branch: "an adapter of the frontend", files: { [frontendAdapter]: `import "#context/presentation/view/notes-block/NotesBlock.marko";\n${project[frontendAdapter]}` }, expected: [
      ["src/frontend/notes/infra/notes-gateway/http-notes-gateway.ts", 1, "The infra layer must not import the presentation layer (src/frontend/notes/presentation/view/notes-block/NotesBlock.marko): an adapter implements a port of the domain, and knows neither the views nor the controllers. Move what the adapter needs into src/frontend/notes/domain/, or the application of the frontend."]
    ] },
  { rule: "infra-imports-no-presentation", branch: "an adapter of the backend", files: { [backendAdapter]: `import "#context/command/add-note/add-note.http.controller.js";\n${project[backendAdapter]}` }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.ts", 1, "The infra layer must not import the presentation layer (src/backend/notes/command/add-note/add-note.http.controller.js): an adapter implements a port of the domain, and knows neither the views nor the controllers. Move what the adapter needs into src/backend/notes/domain/."]
    ] },
  { rule: "infra-imports-no-application", branch: "an adapter of the backend", files: { [backendAdapter]: `import "#context/command/add-note/add-note.dto.js";\n${project[backendAdapter]}` }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.ts", 1, "In the backend, the infra layer must not import the application layer (src/backend/notes/command/add-note/add-note.dto.js): an adapter implements a port, and the use cases call it. Move what the adapter needs into src/backend/notes/domain/, such as a value object that the port takes."]
    ] },
  { rule: "infra-imports-no-application", branch: "an adapter of the frontend, which dtos-sent-by-store checks", files: { [frontendAdapter]: `import "#context/query/list-notes/list-notes.dto.js";\n${project[frontendAdapter]}` }, expected: [] },
  { rule: "di-imports-no-application", branch: "a handler", files: { "src/backend/notes/di.ts": `import "./command/add-note/add-note.handler.js";\n${project["src/backend/notes/di.ts"]}` }, expected: [
      ["src/backend/notes/di.ts", 1, "di.ts must not import the application layer (src/backend/notes/command/add-note/add-note.handler.js): it gives the ports of the domain their adapters of the infra. Remove the import: CAITS finds the handlers and the DTOs in command/ and query/ by itself."]
    ] },
  { rule: "di-imports-no-presentation", branch: "a controller", files: { "src/backend/notes/di.ts": `import "./command/add-note/add-note.http.controller.js";\n${project["src/backend/notes/di.ts"]}` }, expected: [
      ["src/backend/notes/di.ts", 1, "di.ts must not import the presentation layer (src/backend/notes/command/add-note/add-note.http.controller.js): it gives the ports of the domain their adapters of the infra. Remove the import: CAITS finds the controllers in command/ and query/ by itself, and the routes place the views."]
    ] },
  { rule: "context-map-read-by-kernel", branch: "a view", files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": 'import "#context/context-map.js";\n\n<p>Notes</p>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-count/NotesCount.marko", 1, "The presentation imports src/frontend/notes/context-map.js, the context map of notes, but only CAITS reads a context map. Remove the import, publish an event of notes, and let the context map share it."]
    ] },
  { rule: "context-map-read-by-kernel", branch: "a handler", files: { [handler]: 'import "#context/context-map.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The application imports src/backend/notes/context-map.js, the context map of notes, but only CAITS reads a context map. Remove the import, publish an event of notes, and let the context map share it."]
    ] },
  { rule: "context-map-read-by-kernel", branch: "a di.ts", files: { "src/backend/notes/di.ts": `import "./context-map.js";\n${project["src/backend/notes/di.ts"]}` }, expected: [
      ["src/backend/notes/di.ts", 1, "This di.ts imports src/backend/notes/context-map.js, the context map of notes, but only CAITS reads a context map. Remove the import, publish an event of notes, and let the context map share it."]
    ] },
  { rule: "contexts-without-routes", branch: "a handler", files: { [handler]: 'import "/src/routes/_backend/api/notes/+handler.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "The context notes imports src/routes/_backend/api/notes/+handler.js, a route, but the routes use the contexts, never the other way. Move what it needs into src/backend/notes."]
    ] },
  { rule: "contexts-without-routes", branch: "a stylesheet", files: { "src/frontend/notes/presentation/view/notes-block/NotesBlock.scss": '@use "values";\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/NotesBlock.scss", 1, "This stylesheet loads src/routes/_frontend/style/_values.scss, a stylesheet of the routes, but the routes use the contexts, never the other way. Read the values of the theme as CSS variables instead."]
    ] },
  { rule: "contexts-without-routes", branch: "a <style> block of a template", files: { "src/frontend/notes/presentation/view/notes-count/NotesCount.marko": '<style.scss>\n  @use "values";\n</style>\n<p>Notes</p>\n' }, expected: [
      ["src/frontend/notes/presentation/view/notes-count/NotesCount.marko", 2, "This stylesheet loads src/routes/_frontend/style/_values.scss, a stylesheet of the routes, but the routes use the contexts, never the other way. Read the values of the theme as CSS variables instead."]
    ] },

  { rule: "routes-folders", branch: "an HTTP handler", files: { "src/routes/api/+handler.ts": "export const GET = () => null;\n" }, expected: [
      ["src/routes/api/+handler.ts", undefined, "src/routes/api/+handler.ts is outside _frontend and _backend, so it is on no side. Move it to src/routes/_backend/api/+handler.ts."]
    ] },
  { rule: "routes-folders", branch: "a page", files: { "src/routes/home/+page.marko": "<p>Home</p>\n" }, expected: [
      ["src/routes/home/+page.marko", undefined, "src/routes/home/+page.marko is outside _frontend and _backend, so it is on no side. Move it to src/routes/_frontend/home/+page.marko."]
    ] },
  { rule: "routes-folders", branch: "a page of an error out of the root", files: { "src/routes/errors/+404.marko": "<p>Not found</p>\n" }, expected: [
      ["src/routes/errors/+404.marko", undefined, "src/routes/errors/+404.marko is outside _frontend and _backend, so it is on no side. Move it to src/routes/+404.marko: Marko Run reads a page of an error only at the root of the routes."]
    ] },
  { rule: "routes-folders", branch: "another file", files: { "src/routes/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/routes/helpers.ts", undefined, "src/routes/helpers.ts is outside _frontend and _backend, so it is on no side. Move a page or a layout to src/routes/_frontend/, and an HTTP handler to src/routes/_backend/."]
    ] },
  { rule: "frontend-routes-content", branch: "code", files: { "src/routes/_frontend/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/routes/_frontend/helpers.ts", undefined, "helpers.ts is code in the routes, but the routes hold no logic and no test. Move it into a frontend context: the code into its layers, with its test, and let the page place the view that uses it."]
    ] },
  { rule: "frontend-routes-content", branch: "a test", files: { "src/routes/_frontend/messages.test.ts": "test();\n" }, expected: [
      ["src/routes/_frontend/messages.test.ts", undefined, "messages.test.ts is a test in the routes, but the routes hold no logic and no test. Move it into a frontend context: the code into its layers, with its test, and let the page place the view that uses it."]
    ] },
  { rule: "frontend-routes-content", branch: "a stylesheet next to no page", files: { "src/routes/_frontend/messages/messages-page.scss": ".messages-page { color: red; }\n" }, expected: [
      ["src/routes/_frontend/messages/messages-page.scss", undefined, "messages-page.scss is next to no page or layout, but a stylesheet of the routes is in style/, in component/, or next to its page. Move it to src/routes/_frontend/style/, or next to the page that uses it."]
    ] },
  { rule: "frontend-routes-content", branch: "a template out of component/", files: { "src/routes/_frontend/notes/Board.marko": "<p>Board</p>\n" }, expected: [
      ["src/routes/_frontend/notes/Board.marko", undefined, "notes/Board.marko is a template outside component/, but the routes hold their pages, their layouts, and in component/ the components that only their pages use. Move it to src/routes/_frontend/component/, or into a view of a frontend context."]
    ] },
  { rule: "frontend-routes-content", branch: "a document in no folder", files: { "src/routes/_frontend/`sitemap.xml`+handler.ts": "export const GET = () => null;\n" }, expected: [
      ["src/routes/_frontend/`sitemap.xml`+handler.ts", undefined, "`sitemap.xml`+handler.ts is not the route of a document: such a route is a folder named after its file, with its +handler.ts. Move it to src/routes/_frontend/`sitemap.xml`/+handler.ts."]
    ] },
  { rule: "frontend-routes-content", branch: "a document without an extension", files: { "src/routes/_frontend/`notes`/+handler.ts": "export const GET = () => null;\n" }, expected: [
      ["src/routes/_frontend/`notes`/+handler.ts", undefined, "`notes`/+handler.ts is not the route of a document: such a route is a folder named after its file, with its extension, and holds its +handler.ts. Name the folder after the file that it gives, as `sitemap.xml`/+handler.ts."]
    ] },
  { rule: "frontend-routes-content", branch: "a test of a document", files: { "src/routes/_frontend/`notes.xml`/notes.test.ts": "test();\n" }, expected: [
      ["src/routes/_frontend/`notes.xml`/notes.test.ts", undefined, "`notes.xml`/notes.test.ts is a test in the routes, but the routes hold no logic and no test. Move it into a frontend context: the code into its layers, with its test, and let the page place the view that uses it."]
    ] },
  { rule: "backend-routes-content", branch: "a helper", files: { "src/routes/_backend/api/notes/helpers.ts": "export const trim = (text: string) => text.trim();\n" }, expected: [
      ["src/routes/_backend/api/notes/helpers.ts", undefined, "helpers.ts is not a +handler.ts, but the backend routes only give the request to a controller. Move its code into a backend context, in a controller or a handler, and let the route import the controller."]
    ] },
  { rule: "routes-on-their-side", branch: "a route of the frontend", files: { "src/routes/_frontend/component/Notes.marko": 'import "#backend/notes/command/add-note/add-note.http.controller.js";\n\n<p>Notes</p>\n' }, expected: [
      ["src/routes/_frontend/component/Notes.marko", 1, "This route of the frontend imports src/backend/notes/command/add-note/add-note.http.controller.js, a file of the backend, but the frontend and the backend are two projects, which talk only through the HTTP API. Place a view of a frontend context instead, which gets its data from the API through its adapter."]
    ] },
  { rule: "routes-on-their-side", branch: "a route of the backend", files: { [backendRoute]: `import "#frontend/notes/presentation/view/notes-block/NotesBlock.marko";\n${project[backendRoute]}` }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 1, "This route of the backend imports src/frontend/notes/presentation/view/notes-block/NotesBlock.marko, a file of the frontend, but the frontend and the backend are two projects, which talk only through the HTTP API. Give the request to a controller of a backend context instead."]
    ] },
  { rule: "routes-through-presentation", branch: "a file of a use case of the backend", files: { [backendRoute]: 'import "#backend/notes/command/add-note/add-note.dto.js";\n' }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 1, "This route imports src/backend/notes/command/add-note/add-note.dto.js, of the application of notes, but a route reaches a context only through its presentation. Import the controller of the use case, AddNoteHttpController (src/backend/notes/command/add-note/add-note.http.controller.ts), and give it the request: `controller(AddNoteHttpController).handle(ctx.request)`."]
    ] },
  { rule: "routes-through-presentation", branch: "the domain of the backend", files: { [backendRoute]: 'import "#backend/notes/domain/entity/Note.js";\n' }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 1, "This route imports src/backend/notes/domain/entity/Note.js, of the domain of notes, but a route reaches a context only through its presentation. Import the controller of the use case, and give it the request: `controller(SomethingController).handle(ctx.request)`."]
    ] },
  { rule: "routes-through-presentation", branch: "a route of the frontend", files: { "src/routes/_frontend/+page.marko": 'import "#frontend/notes/query/list-notes/list-notes.dto.js";\n\n<main/>\n' }, expected: [
      ["src/routes/_frontend/+page.marko", 1, "This route imports src/frontend/notes/query/list-notes/list-notes.dto.js, of the application of notes, but a route reaches a context only through its presentation. Place a view of src/frontend/notes/presentation/view/ instead."]
    ] },
  { rule: "routes-through-presentation", branch: "the store of a frontend context", files: { "src/routes/_frontend/+page.marko": 'import notesStore from "#frontend/notes/presentation/store/notesStore.js";\n\n<main/>\n' }, expected: [
      ["src/routes/_frontend/+page.marko", 1, "This route imports src/frontend/notes/presentation/store/notesStore.js, the store of notes, but a page places the views, and the views read the store. Place a view of src/frontend/notes/presentation/view/ instead."]
    ] },
  { rule: "routes-through-presentation", branch: "a component of a frontend context", files: { "src/routes/_frontend/+page.marko": 'import NoteLabel from "#frontend/notes/presentation/component/note-label/NoteLabel.marko";\n\n<main/>\n' }, expected: [] },
  { rule: "routes-take-no-frontend", branch: "a page", files: { "src/routes/_frontend/+page.marko": '<button onClick() { frontendOf($global, "notes"); }>Charger</button>\n' }, expected: [
      ["src/routes/_frontend/+page.marko", 1, "This route takes the frontend of notes, but a route only places views. Move the code into a view of src/frontend/notes/presentation/view/, which takes its frontend with frontendOf, and place the view in the page."]
    ] },

  { rule: "production-imports-no-test-support", branch: "an adapter", files: { [backendAdapter]: `import "@ingenioz-it/caits/testing/backend/infra";\n${project[backendAdapter]}` }, expected: [
      ["src/backend/notes/infra/note-repository/in-memory-note-repository.ts", 1, "This file imports @ingenioz-it/caits/testing/backend/infra, the test support of CAITS, but the production code never uses the tools of the tests. Move the code that needs it into a test."]
    ] },
  { rule: "production-imports-only-src", branch: "a file of test/", files: { [handler]: 'import "../../../../../test/support/notes.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports test/support/notes.js, outside src, but the production code imports nothing outside src: test/ and quality/ are not part of the app. Move what it needs into src/backend/notes."]
    ] },
  { rule: "production-imports-only-src", branch: "a file of another folder", files: { [handler]: 'import "../../../../../scripts/notes.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports scripts/notes.js, outside src, but the production code imports nothing outside src: that folder is not part of the app. Move what it needs into src/backend/notes."]
    ] },
  {
    rule: "production-imports-only-src", branch: "the kernel by its path",
    files: { [handler]: 'import "../../../../../node_modules/@ingenioz-it/caits/src/di/Container.js";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This file imports node_modules/@ingenioz-it/caits/src/di/Container.js, a file of CAITS, by its path. Import it by its name, @ingenioz-it/caits/di/Container."]
    ]
  },
  {
    rule: "production-imports-only-src", branch: "a route",
    files: { [backendRoute]: `import "../../../../../test/support/notes.js";\n${project[backendRoute]}` }, expected: [
      ["src/routes/_backend/api/notes/+handler.ts", 1, "This file imports test/support/notes.js, outside src, but the production code imports nothing outside src: test/ and quality/ are not part of the app. Move what it needs into src."]
    ]
  },

  { rule: "exceptions-in-quality", branch: "a comment of ESLint", files: { [handler]: "\n// eslint-disable-next-line @typescript-eslint/no-explicit-any\nimport type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 2, "This comment turns off a check, `eslint-disable-next-line @typescript-eslint/no-explicit-any`, so the exception hides in the code. Fix the code, or turn the rule off for this file only in quality/eslint.config.js."]
    ] },
  { rule: "exceptions-in-quality", branch: "a comment of TypeScript", files: { [handler]: "// @ts-ignore\nimport type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This comment turns off a check, `@ts-ignore`, so the exception hides in the code. Fix the type."]
    ] },
  { rule: "exceptions-in-quality", branch: "a comment of the coverage", files: { [handler]: "/* v8 ignore next */\nimport type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This comment turns off a check, `v8 ignore next`, so the exception hides in the code. Test these lines, or leave this file out of the coverage in quality/vite.config.ts."]
    ] },
  { rule: "exceptions-in-quality", branch: "a comment of Stryker", files: { [handler]: "// Stryker disable next-line all\nimport type { AddNoteOutput } from \"./add-note.dto.js\";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.handler.ts", 1, "This comment turns off a check, `Stryker disable next-line all`, so the exception hides in the code. Kill the mutant with a test, or leave this file out of the mutants in quality/stryker.config.mjs."]
    ] },
  { rule: "exceptions-in-quality", branch: "a test that does not run", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": "test(() => {});\ntest.skip(() => {});\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 2, "`test.skip` keeps the test from running, but every test runs, every time, and passes. Remove .skip, and fix the test or the code."]
    ] },
  { rule: "exceptions-in-quality", branch: "a test that runs alone", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": "test.only(() => {});\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "`test.only` keeps the other tests from running, but every test runs, every time, and passes. Remove .only."]
    ] },
  { rule: "exceptions-in-quality", branch: "a test that may fail", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": "test.fails(() => {});\n" }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "`test.fails` lets the test pass when it fails, but every test runs, every time, and passes. Remove .fails, and fix the test or the code."]
    ] },
  { rule: "exceptions-in-quality", branch: "a test that runs alone, for each of its cases", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'test.only.each([1])("adds %i", () => {});\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "`test.only` keeps the other tests from running, but every test runs, every time, and passes. Remove .only."]
    ] },
  { rule: "exceptions-in-quality", branch: "a test that runs alone, for each case of a table in a tagged template", files: { "src/backend/notes/command/add-note/add-note.application.test.ts": 'test.only.each`text\n${"a"}`("adds $text", () => {});\n' }, expected: [
      ["src/backend/notes/command/add-note/add-note.application.test.ts", 1, "`test.only` keeps the other tests from running, but every test runs, every time, and passes. Remove .only."]
    ] },
  { rule: "exceptions-in-quality", branch: "a file of code that is not a .ts file", files: { "src/frontend/notes/presentation/view/notes-block/notes.mts": "export const notes = [];\n" }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/notes.mts", undefined, "notes.mts is a file of code that is not a .ts file, so the coverage and the mutation tests do not read it: they read the .ts files of src. Rename it notes.ts."]
    ] },
  { rule: "exceptions-in-quality", branch: "a file of JSX", files: { "src/frontend/notes/presentation/view/notes-block/notes.tsx": "export const notes = [];\n" }, expected: [
      ["src/frontend/notes/presentation/view/notes-block/notes.tsx", undefined, "notes.tsx is a file of code that is not a .ts file, so the coverage and the mutation tests do not read it: they read the .ts files of src. Rename it notes.ts, and write its markup in a Marko template."]
    ] }
];

describe("the messages of the rules", () => {
  test.for(messages)("$rule: $branch", ({ rule, files, packages, expected }) => {
    expect(checkWith(files, packages).filter(violation => violation.rule === rule).map(({ file, line, message }) => [file, line, message])).toEqual(expected);
  });

  test("each rule has its messages", () => {
    expect(new Set(messages.map(({ rule }) => rule))).toEqual(new Set(rules.map(({ name }) => name)));
  });
});

describe("the engine", () => {
  const sources = [{ path: "src/backend/notes/domain/entity/Note.ts", text: 'import "uuid";\n\nimport "#context/domain/error/InvalidNoteError.js";\nexport class Note {}\n' }];
  const name = "under-test";
  const description = "The rule of a test.";

  test("a check gives a message, a message at a line, or a list of both", () => {
    /** @type {Rule} */
    const rule = { name, description, on: "file", check: () => ["It is wrong.", { line: 4, message: "It is wrong here." }] };

    expect(checkArchitecture(ROOT, sources, [rule]).violations).toEqual([
      { rule: name, file: "src/backend/notes/domain/entity/Note.ts", message: "It is wrong." },
      { rule: name, file: "src/backend/notes/domain/entity/Note.ts", message: "It is wrong here.", line: 4 }
    ]);
  });

  /** The lines of the messages of a rule on the imports of the sources, whose imports are at the lines 1 and 3. @type {(check: Rule["check"]) => (number | undefined)[]} */
  const importLinesOf = check => checkArchitecture(ROOT, sources, [/** @type {Rule} */ ({ name, description, on: "import", check })]).violations.map(({ line }) => line);

  test("a string message of a rule on the imports is at the line of the import", () => {
    expect(importLinesOf(() => "It is wrong.")).toEqual([1, 3]);
  });

  test("a message without a line of a rule on the imports is at the line of the import", () => {
    expect(importLinesOf(() => ({ message: "It is wrong." }))).toEqual([1, 3]);
  });

  test("a message of a rule on the imports keeps its own line", () => {
    expect(importLinesOf(() => ({ line: 2, message: "It is wrong there." }))).toEqual([2, 2]);
  });

  test("a rule on the imports reads the project, as a rule on the files does", () => {
    /** @type {Rule} */
    const rule = { name, description, on: "import", check: ({ internal }, { paths, packages }) => internal && `${[...paths].join()} ${JSON.stringify(packages)}` };

    expect(checkArchitecture(ROOT, sources, [rule], { domain: ["uuid"] }).violations.map(({ message }) => message))
      .toEqual(['src/backend/notes/domain/entity/Note.ts {"domain":["uuid"]}']);
  });

  test("a rule on the project gives the line of a message, if it has one", () => {
    /** @type {Rule} */
    const rule = { name, description, on: "project", check: () => [{ file: "src/a.ts", line: 2, message: "It is wrong." }, { file: "src/b.ts", message: "It is wrong too." }] };

    expect(checkArchitecture(ROOT, sources, [rule]).violations).toEqual([
      { rule: name, file: "src/a.ts", message: "It is wrong.", line: 2 },
      { rule: name, file: "src/b.ts", message: "It is wrong too." }
    ]);
  });

  test("an import.meta.glob imports each file of the project that one of its patterns matches, but the files that its call leaves aside", () => {
    const stores = [
      { path: "src/frontend/notes/presentation/view/notes-block/stores.ts", text: 'export const stores = import.meta.glob(["/src/frontend/*/presentation/store/*.ts", "!**/alertsStore.ts"]);\n' },
      { path: "src/frontend/users/presentation/store/usersStore.ts", text: "export default {};\n" },
      { path: "src/frontend/notes/presentation/store/notesStore.ts", text: "export default {};\n" },
      { path: "src/frontend/alerts/presentation/store/alertsStore.ts", text: "export default {};\n" }
    ];
    /** @type {string[]} */
    const links = [];
    /** @type {Rule} */
    const rule = { name, description, on: "import", check: ({ specifier, internal, target, to, line }) => { links.push(`${specifier} ${internal} ${target} ${to.context} ${line}`); } };

    checkArchitecture(ROOT, stores, [rule]);

    expect(links).toEqual([
      "/src/frontend/*/presentation/store/*.ts true src/frontend/notes/presentation/store/notesStore.ts notes 1",
      "/src/frontend/*/presentation/store/*.ts true src/frontend/users/presentation/store/usersStore.ts users 1"
    ]);
  });

  test("a pattern of import.meta.glob that breaks a rule for several files breaks it once, for the first of them", () => {
    const stores = [
      { path: "src/frontend/notes/presentation/view/notes-block/stores.ts", text: 'export const stores = import.meta.glob("/src/frontend/*/presentation/store/*.ts");\n' },
      { path: "src/frontend/users/presentation/store/usersStore.ts", text: "export default {};\n" },
      { path: "src/frontend/alerts/presentation/store/alertsStore.ts", text: "export default {};\n" }
    ];
    /** @type {Rule} */
    const rule = { name, description, on: "import", check: ({ target }) => `It imports ${target}.` };

    expect(checkArchitecture(ROOT, stores, [rule]).violations.map(({ message }) => message)).toEqual(["It imports src/frontend/alerts/presentation/store/alertsStore.ts."]);
  });

  test("a shortcut that the imports of the package.json of the project give leads to its folder, as those of CAITS do", () => {
    const root = folderWith({
      "package.json": JSON.stringify({ imports: { "#backend/*": "./src/backend/*", "#component/*": "./src/routes/_frontend/component/*", "#config": "./src/routes/_frontend/config.ts" } })
    });
    const view = [{ path: "src/frontend/notes/presentation/view/notes-block/notes.ts", text: 'import "#component/Logo.marko";\nimport "#config";\nimport "#backend/notes/di.js";\nimport "#other/x.js";\n' }];
    /** @type {Rule} */
    const rule = { name, description, on: "import", check: ({ internal, target }) => `${internal} ${target}` };

    try {
      expect(checkArchitecture(root, view, [rule]).violations.map(({ message }) => message))
        .toEqual(["true src/routes/_frontend/component/Logo.marko", "true src/routes/_frontend/config.ts", "true src/backend/notes/di.js", "false #other/x.js"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reads the files of src/ and test/ that hold code, a template or a stylesheet: TypeScript and JavaScript of each kind, Marko and SCSS", () => {
    const kinds = ["a.ts", "b.d.ts", "c.mts", "d.cts", "e.tsx", "f.jsx", "g.js", "h.mjs", "i.cjs", "j.marko", "k.scss"];
    const root = folderWith(Object.fromEntries([...kinds.map(kind => `src/x/${kind}`), "src/x/l.md", "src/x/package.json", "test/m.ts", "quality/n.ts"].map(path => [path, ""])));

    try {
      expect(sourcesOf(root).map(({ path }) => path).sort()).toEqual([...kinds.map(kind => `src/x/${kind}`), "test/m.ts"].sort());
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.for(/** @type {[string, unknown, string][]} */ ([
    ["a key that is no layer", { domian: [] }, " (domian)"],
    ["a list that is a name", { domain: "uuid" }, " (domain)"],
    ["a list that holds no name", { domain: [1] }, " (domain)"],
    ["no object", null, ""],
    ["a list", [], ""]
  ]))("refuses packages that are not lists of names, by the key of a layer: %s", ([, packages, which]) => {
    expect(() => checkArchitecture(ROOT, sources, [], /** @type {Packages} */ (packages)))
      .toThrow(`quality/imports.mjs must export the packages that each layer may import, as lists of names: { domain: […], application: […], presentation: […], infra: […], di: […], contextMap: […] }${which}`);
  });
});

describe("the exceptions", () => {
  const domainTest = "src/backend/notes/domain/entity/Note.domain.test.ts";
  const view = "src/frontend/notes/presentation/view/notes-block/NotesBlock.marko";
  const withComment = (/** @type {string} */ comment) => `${comment}\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n`;

  test.for([
    ["a rule of ESLint, for a line", "// eslint-disable-next-line no-console"],
    ["the rules of ESLint, for a file", "/* eslint-disable */"],
    ["a rule of ESLint, set in the file", "/* eslint no-console: off */"],
    ["an error of TypeScript", "// @ts-expect-error: the text is a number"],
    ["the types of a file", "// @ts-nocheck"],
    ["a line of the coverage", "/* v8 ignore next */"],
    ["a branch of the coverage, for istanbul", "/* istanbul ignore else */"],
    ["the mutants of a line", "// Stryker disable next-line all"]
  ])("a comment that turns off %s breaks exceptions-in-quality", ([, comment]) => {
    expect(violationsWith({ [handler]: withComment(comment) })).toEqual([["exceptions-in-quality", handler]]);
  });

  test("a comment that only names a tool is a comment", () => {
    expect(violationsWith({ [handler]: withComment("// eslint reads this file, and v8 runs it: Stryker mutates it") })).toEqual([]);
  });

  test("a test turns off no check either", () => {
    expect(violationsWith({ [domainTest]: "/* v8 ignore start */\ntest(() => {});\n" })).toEqual([["exceptions-in-quality", domainTest]]);
  });

  test("a template turns off no check: its script, and its own comments", () => {
    expect(violationsWith({ [view]: "<script>\n  // @ts-ignore\n  document.title = 1;\n</script>\n" })).toEqual([["exceptions-in-quality", view]]);
    expect(violationsWith({ [view]: "// @ts-nocheck\n<p>Notes</p>\n" })).toEqual([["exceptions-in-quality", view]]);
  });

  test.for([
    ["a skipped test", "test.skip(\"adds a note\", () => {});"],
    ["a test that runs alone", "describe.only(\"notes\", () => {});"],
    ["a test skipped on a condition", "test.skipIf(process.env.CI)(\"adds a note\", () => {});"],
    ["a test that may fail", "it.fails(\"adds a note\", () => {});"],
    ["a test that runs alone, for each of its cases", "test.only.each([1, 2])(\"adds %i notes\", () => {});"],
    ["tests skipped, for each of their cases", "describe.skip.each([1])(\"%i notes\", () => {});"],
    ["a test skipped, for each of its cases", "test.skip.for([1])(\"adds %i notes\", () => {});"],
    ["a test skipped in a test of its own", "test.extend({}).skip(\"adds a note\", () => {});"]
  ])("%s breaks exceptions-in-quality", ([, code]) => {
    expect(violationsWith({ [domainTest]: `${code}\n` })).toEqual([["exceptions-in-quality", domainTest]]);
  });

  test("a call named skip, out of the functions of the tests, is a call", () => {
    expect(violationsWith({ [domainTest]: "test(() => { rows.skip(1); });\n" })).toEqual([]);
  });
});

describe("the tests", () => {
  const applicationTest = "src/backend/notes/command/add-note/add-note.application.test.ts";
  const viewTest = "src/frontend/notes/presentation/view/notes-block/NotesBlock.presentation.test.ts";

  test("a test of a context reads its context and the context shared of its side", () => {
    expect(violationsWith({ [applicationTest]: 'import { Note } from "#context/domain/entity/Note.js";\nimport { NotePosted } from "#shared/domain/event/NotePosted.js";\n\ntest(({ app }) => applicationScenario(app).givenTheDto([Note, NotePosted]));\n' })).toEqual([]);
  });

  test("a test of a context that reads the context shared of the other side breaks tests-in-one-context", () => {
    expect(violationsWith({ [applicationTest]: 'import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";\n\ntest(({ app }) => applicationScenario(app).givenTheDto(new LabelChosen()));\n' })).toEqual([["tests-in-one-context", applicationTest]]);
  });

  test("each test of a use case drives the use case through the scenario of its layer, after app.send(…) or not", () => {
    expect(violationsWith({
      [applicationTest]: 'describe("add note", () => {\n  test("adds a note", ({ app }) => applicationScenario(app).givenTheDto(new AddNoteCommand()));\n  test.for([1])("adds %i notes", async (count, { app }) => {\n    await app.send(new AddNoteCommand());\n    await applicationScenario(app).givenTheDto(new AddNoteCommand());\n  });\n});\n',
      "src/backend/notes/command/add-note/add-note.http.presentation.test.ts": 'test("answers 201", ({ app }) => presentationScenario(app).givenTheRequest("POST", "/api/notes").expectTheResponseToBe(201));\n',
      "src/frontend/notes/query/list-notes/list-notes.application.test.ts": 'test("lists the notes", ({ app }) => applicationScenario(app).givenTheDto(new ListNotesQuery()));\n'
    })).toEqual([]);
  });

  test("a test of a view builds the frontend of its context: testPresentation and mountView take no context", () => {
    expect(violationsWith({ [viewTest]: 'test(() => [testPresentation(), mountView(NotesBlock)]);\n' })).toEqual([]);
  });

  test("a test out of src/ may read one context", () => {
    const endToEnd = "test/e2e/notes.spec.ts";
    expect(violationsWith({ [endToEnd]: 'import { Label } from "#frontend/notes/domain/value-object/Label.js";\n\ntest(() => Label);\n' })).toEqual([]);
  });

  test("a test out of src/ that reads a context and the context shared of the other side breaks tests-in-one-context", () => {
    const endToEnd = "test/e2e/notes.spec.ts";
    expect(violationsWith({ [endToEnd]: 'import { Label } from "#frontend/notes/domain/value-object/Label.js";\nimport { NotePosted } from "#shared/domain/event/NotePosted.js";\n\ntest(() => [Label, NotePosted]);\n' })).toEqual([["tests-in-one-context", endToEnd]]);
  });
});

describe("the use cases", () => {
  const useCase = "src/backend/notes/command/add-note";

  test("an endpoint lives in one folder: the DTOs, the handler and the controller of its use case, with their tests", () => {
    expect(violationsWith({
      [`${useCase}/add-note.application.test.ts`]: "test();\n",
      [`${useCase}/add-note.http.presentation.test.ts`]: "test();\n",
      [`${useCase}/add-note.form.controller.ts`]: 'import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteFormController extends Controller {}\n'
    })).toEqual([]);
  });

  test.for([
    ["the test of the handler", "src/backend/notes/command/add-note/add-note.test.ts", "backend-use-case-shape"],
    ["the test of a controller", "src/backend/notes/command/add-note/add-note.http.test.ts", "backend-use-case-shape"],
    ["the test of a use case of the frontend", "src/frontend/notes/query/list-notes/list-notes.test.ts", "frontend-use-case-shape"]
  ])("the name of a test of a use case says the layer that it tests, application or presentation: %s", ([, file, rule]) => {
    expect(violationsWith({ [file]: "test();\n" })).toEqual([[rule, file]]);
  });

  test.for(["./add-note.http.controller.js", "./add-note.http.controller.ts", "./add-note.http.controller"])("the controller is of the presentation, imported as %s", specifier => {
    expect(violationsWith({ [handler]: `import "${specifier}";\n\nimport type { AddNoteOutput } from "./add-note.dto.js";\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n` }))
      .toEqual([["application-imports-no-presentation", handler]]);
  });

  test("the context map is what it is, imported without the extension of its file too", () => {
    const di = "src/backend/notes/di.ts";
    expect(violationsWith({ [di]: `import "./context-map";\n${project[di]}` })).toEqual([["context-map-read-by-kernel", di]]);
  });

  test.for([
    ["the use cases in application/", "src/backend/notes/application/command/add-note/add-note.handler.ts"],
    ["the controllers in presentation/", "src/backend/notes/presentation/add-note-http/add-note-http.controller.ts"],
    ["the use cases of the frontend in application/", "src/frontend/notes/application/query/list-notes/list-notes.handler.ts"],
    ["the events of the frontend in application/", "src/frontend/notes/application/event/NotesLoaded.ts"]
  ])("a context holds no layer folder but its domain, its infra, and, in the frontend, its events and its presentation: %s", ([, file]) => {
    expect(violationsWith({ [file]: "export class Moved {}\n" })).toEqual([["context-content", file]]);
  });
});

describe("the rules on the stylesheets", () => {
  const viewStylesheet = "src/frontend/notes/presentation/view/notes-block/NotesBlock.scss";
  const theme = "../../../../../routes/_frontend/style/theme";

  test.for([
    ["@use", `@use "${theme}";\n`],
    ["@forward", `@forward "${theme}";\n`],
    ["@import", `@import "reset", "${theme}";\n`]
  ])("a stylesheet that loads a file with %s follows the rules of the imports", ([, text]) => {
    expect(violationsWith({ [viewStylesheet]: text })).toEqual([["imports-by-shortcut", viewStylesheet], ["contexts-without-routes", viewStylesheet]]);
  });

  test("a View that loads the values of the routes, by the load path of Sass, breaks contexts-without-routes", () => {
    expect(violationsWith({ [viewStylesheet]: '@use "values";\n' })).toEqual([["contexts-without-routes", viewStylesheet]]);
  });

  test("a stylesheet of the routes out of style/, and next to no page or layout, breaks frontend-routes-content", () => {
    const stylesheet = "src/routes/_frontend/messages/messages-page.scss";
    expect(violationsWith({ [stylesheet]: ".messages-page { color: red; }\n" })).toEqual([["frontend-routes-content", stylesheet]]);
  });
});

describe("the routes of the documents", () => {
  test("a document at a path of its own, in a folder named after its file, gives a view and breaks no rule", () => {
    expect(violationsWith({ "src/routes/_frontend/blog/`rss.xml`/+handler.ts": 'export { notesFeed as GET } from "#frontend/notes/presentation/view/notes-feed/notesFeed.js";\n' })).toEqual([]);
  });

  const view = 'export { picture as GET } from "#frontend/notes/presentation/view/picture/picture.js";\n';

  test.for([
    { name: "a document at a dynamic address", files: { "src/routes/_frontend/img/$picture/+handler.ts": view } },
    { name: "a document at every address under a path", files: { "src/routes/_frontend/img/$$path/+handler.ts": view } },
    { name: "a page at a dynamic address, with its handler", files: { "src/routes/_frontend/notes/$slug/+page.marko": "<p>A note</p>\n", "src/routes/_frontend/notes/$slug/+handler.ts": view } }
  ])("$name gives a view and breaks no rule", ({ files }) => {
    expect(violationsWith(files)).toEqual([]);
  });

  test.for([
    ["a page of the frontend has a handler", "src/routes/_frontend/notes/+handler.ts"],
    ["the folder of the handler is under a dynamic address", "src/routes/_frontend/notes/$slug/edit/+handler.ts"],
    ["a dynamic address is a flat route", "src/routes/_frontend/notes/$slug+handler.ts"],
    ["the name of a folder holds a $ after its start", "src/routes/_frontend/notes$slug/+handler.ts"],
    ["the code of a dynamic address is not its handler", "src/routes/_frontend/notes/$slug/note.ts"],
    ["the folder of a document names no file", "src/routes/_frontend/`notes`/+handler.ts"],
    ["a document is a flat route", "src/routes/_frontend/`sitemap.xml`+handler.ts"],
    ["a document is a file of its own", "src/routes/_frontend/`sitemap.xml`.ts"]
  ])("%s: it breaks frontend-routes-content", ([, path]) => {
    expect(violationsWith({ [path]: "export const GET = () => null;\n" })).toEqual([["frontend-routes-content", path]]);
  });
});

describe("the routes hold no logic and no test", () => {
  test.for([
    ["a module of TypeScript in component/", "src/routes/_frontend/component/notes.ts", "export const trim = (text: string) => text.trim();\n"],
    ["a test in component/", "src/routes/_frontend/component/Notes.test.ts", "test();\n"],
    ["a test next to a page", "src/routes/_frontend/notes/notes-page.test.ts", "test();\n"],
    ["a test of a document", "src/routes/_frontend/`notes.xml`/notes.test.ts", "test();\n"]
  ])("%s breaks frontend-routes-content", ([, path, text]) => {
    expect(violationsWith({ [path]: text })).toEqual([["frontend-routes-content", path]]);
  });

  test("a component of Marko in component/, and its stylesheet, break no rule", () => {
    expect(violationsWith({ "src/routes/_frontend/component/Logo.marko": "<svg/>\n", "src/routes/_frontend/component/Logo.scss": ".logo { width: 2rem; }\n" })).toEqual([]);
  });

  test("tells where the code that a test reads goes", () => {
    const sources = Object.entries({ ...project, "src/routes/_frontend/component/notes.ts": "export const trim = (text: string) => text.trim();\n" }).map(([path, text]) => ({ path, text }));
    const [violation] = checkArchitecture(ROOT, sources, rules).violations;
    expect(violation.message).toBe(
      "component/notes.ts is code in the routes, but the routes hold no logic and no test. Move it into a frontend context: the code into its layers, with its test, and let the page place the view that uses it."
    );
  });
});

describe("the components of the frontend", () => {
  const component = "src/frontend/notes/presentation/component/note-label/NoteLabel.marko";

  test("a component takes the frontend of its context, publishes its events and reads its store", () => {
    const imports = 'import { frontendOf } from "@ingenioz-it/caits/di/frontend";\nimport { NotesRequested } from "#context/event/NotesRequested.js";\nimport type { NotesState } from "#context/presentation/store/notesStore.js";\n';
    const markup = '<button onClick() { frontendOf($global, "notes").events.publish(new NotesRequested()); }>Notes</button>\n';
    expect(violationsWith({ [component]: `${imports}\n${markup}` })).toEqual([]);
  });

  test("a component that takes the frontend of another context breaks views-take-own-frontend", () => {
    expect(violationsWith({ [component]: '<button onClick() { frontendOf($global, "alerts"); }>Charger</button>\n' })).toEqual([["views-take-own-frontend", component]]);
  });

  test("a view imports the components of its context, and places those of the context shared by their tag", () => {
    const view = "src/frontend/notes/presentation/view/notes-count/NotesCount.marko";
    const imports = 'import NoteLabel from "#context/presentation/component/note-label/NoteLabel.marko";\n';
    expect(violationsWith({ [view]: `${imports}\n<NoteLabel label=input.label/><badge label=input.label/>\n` })).toEqual([]);
  });
});

describe("the events of shared in the frontend", () => {
  const labelChosen = 'import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";\n';

  test("a component, the store, a handler and an adapter import no event of shared: the context map shares them, and hears them", () => {
    const component = "src/frontend/notes/presentation/component/note-label/NoteLabel.marko";
    const frontendHandler = "src/frontend/notes/query/list-notes/list-notes.handler.ts";
    expect(violationsWith({
      [component]: `${labelChosen}\n<p>Notes</p>\n`,
      [store]: `${labelChosen}\nexport default { share: () => new LabelChosen() };\n`,
      [frontendHandler]: `${labelChosen}\nexport class ListNotesHandler {}\n`,
      [frontendAdapter]: `${labelChosen}import type { NotesGateway } from "#context/domain/port/notes-gateway/NotesGateway.js";\n\nexport class HttpNotesGateway implements NotesGateway { async list() { return []; } }\n`
    })).toEqual([["shared-events-in-map", frontendAdapter], ["shared-events-in-map", frontendHandler], ["shared-events-in-map", store], ["shared-events-in-map", component]]);
  });

  test("the domain of a context names no event of shared either", () => {
    const entity = "src/frontend/notes/domain/entity/Note.ts";
    expect(violationsWith({ [entity]: `${labelChosen}\nexport class Note {}\n` })).toEqual([["shared-events-in-map", entity]]);
  });

  test("the test of a view may read the events of shared", () => {
    expect(violationsWith({ "src/frontend/notes/presentation/view/notes-block/NotesBlock.presentation.test.ts": `${labelChosen}\ntest(() => new LabelChosen());\n` })).toEqual([]);
  });

  test("the components of shared publish its events on its bus, the shared bus", () => {
    const badge = "src/frontend/shared/presentation/component/badge/index.marko";
    const imports = 'import { frontendOf } from "@ingenioz-it/caits/di/frontend";\nimport { LabelChosen } from "#context/event/LabelChosen.js";\n';
    expect(violationsWith({ [badge]: `${imports}\n<button onClick() { frontendOf($global, "shared").events.publish(new LabelChosen()); }>Choisir</button>\n` })).toEqual([]);
  });
});

describe("the events of shared in the backend", () => {
  const notePosted = 'import { NotePosted } from "#shared/domain/event/NotePosted.js";\n';

  test("a handler, an entity, a controller, an adapter and a di.ts import no event of shared: the context map shares them, and hears them", () => {
    const di = "src/backend/notes/di.ts";
    expect(violationsWith({
      [handler]: `${notePosted}import { AddNoteOutput } from "./add-note.dto.js";\n\nexport class AddNoteHandler { execute(): AddNoteOutput { return new AddNoteOutput(); } }\n`,
      [entity]: `${notePosted}\nexport class Note {}\n`,
      [controller]: `${notePosted}import { Controller } from "@ingenioz-it/caits/messaging/Controller";\n\nexport class AddNoteHttpController extends Controller {}\n`,
      [backendAdapter]: `${notePosted}import type { NoteRepository } from "#context/domain/port/note-repository/NoteRepository.js";\n\nexport class InMemoryNoteRepository implements NoteRepository { async add() {} }\n`,
      [di]: `${notePosted}\nexport default () => {};\n`
    })).toEqual([["shared-events-in-map", di], ["shared-events-in-map", entity], ["shared-events-in-map", backendAdapter], ["shared-events-in-map", handler], ["shared-events-in-map", controller]]);
  });

  test("a handler publishes the events of its context, and the context map shares them", () => {
    const imports = 'import type { EventPublisher } from "@ingenioz-it/caits/messaging/EventPublisher";\nimport { NoteAdded } from "#context/domain/event/NoteAdded.js";\nimport { AddNoteOutput } from "./add-note.dto.js";\n';
    expect(violationsWith({ [handler]: `${imports}\nexport class AddNoteHandler {\n  constructor(private readonly events: EventPublisher<NoteAdded>) {}\n\n  execute(): AddNoteOutput { this.events.publish(new NoteAdded()); return new AddNoteOutput(); }\n}\n` })).toEqual([]);
  });

  test("the test of a flow may read the events of shared", () => {
    expect(violationsWith({ "src/backend/notes/context-map.test.ts": `${notePosted}\ntest(() => new NotePosted());\n` })).toEqual([]);
  });

  test("the handlers of the context shared publish its events", () => {
    const announce = "src/backend/shared/command/announce/announce.handler.ts";
    const imports = 'import { NotePosted } from "#context/domain/event/NotePosted.js";\nimport { AnnounceOutput } from "./announce.dto.js";\n';
    expect(violationsWith({
      "src/backend/shared/command/announce/announce.dto.ts": "export class AnnounceCommand {}\nexport class AnnounceOutput {}\n",
      [announce]: `${imports}\nexport class AnnounceHandler { execute(): AnnounceOutput { void new NotePosted(); return new AnnounceOutput(); } }\n`
    })).toEqual([]);
  });
});

describe("the context maps of the frontend", () => {
  test("a context map translates between the events of shared and those of its context: it imports no other context", () => {
    const map = "src/frontend/notes/context-map.ts";
    expect(violationsWith({ [map]: 'import "#frontend/alerts/event/AlertRaised.js";\n\nexport default [];\n' })).toEqual([["contexts-isolated", map]]);
  });

  test("a context map of the backend imports no other context", () => {
    expect(violationsWith({ [contextMap]: `import "#backend/alerts/command/raise/raise.dto.js";\n${project[contextMap]}` })).toEqual([["contexts-isolated", contextMap]]);
  });

  test("the backend has no context map of its whole: src/backend holds the contexts", () => {
    expect(violationsWith({ "src/backend/context-map.ts": "export default [];\n" })).toEqual([["sides-hold-contexts", "src/backend/context-map.ts"]]);
  });

  test("the frontend has no context map of its whole either: src/frontend holds the contexts", () => {
    expect(violationsWith({ "src/frontend/context-map.ts": "export default [];\n" })).toEqual([["sides-hold-contexts", "src/frontend/context-map.ts"]]);
  });

  test("the context shared of the backend has no context map either", () => {
    expect(violationsWith({ "src/backend/shared/context-map.ts": "export default [];\n" })).toEqual([["shared-hears-no-context", "src/backend/shared/context-map.ts"]]);
  });
});

describe("the lines of the context maps", () => {
  const frontendMap = "src/frontend/notes/context-map.ts";
  const alertsMap = "src/frontend/alerts/context-map.ts";
  /** A context alerts whose map hears LabelChosen of shared, and shares its AlertShown as ThemeAsked of shared. */
  const alertsFiles = {
    "src/frontend/alerts/di.ts": "export default () => {};\n",
    "src/frontend/alerts/event/AlertShown.ts": 'export class AlertShown {\n  readonly type = "alerts.shown" as const;\n}\n',
    "src/frontend/shared/event/ThemeAsked.ts": 'export class ThemeAsked {\n  readonly type = "shared.theme-asked" as const;\n}\n',
    [alertsMap]: `import { share, when } from "@ingenioz-it/caits/messaging/FrontendContextMap";
import { AlertShown } from "#context/event/AlertShown.js";
import { LabelChosen } from "#frontend-shared/event/LabelChosen.js";
import { ThemeAsked } from "#frontend-shared/event/ThemeAsked.js";

export default [when(LabelChosen, () => [new AlertShown()]), share(AlertShown, () => [new ThemeAsked()])];
`
  };
  const backendMapOf = (/** @type {string} */ lines) => ({ [contextMap]: `${BACKEND_MAP_IMPORTS}\nexport default [${lines}];\n` });

  test("a context map of the frontend reacts to no event of its context: react is a line of the backend", () => {
    const imports = `${FRONTEND_MAP_IMPORTS}import { react } from "@ingenioz-it/caits/messaging/ContextMap";\n`;
    expect(messagesWith({ [frontendMap]: `${imports}\nexport default [when(LabelChosen, () => [new NotesRequested()]), react(NoteLabelChosen, () => [new NotesRequested()])];\n` })).toEqual([
      ["context-map-holds-lines", "The item `react(NoteLabelChosen, () => [new NotesRequested()])` is not a line: each line of a context map of the frontend is made with when(…) or share(…). Write it `when(SharedEvent, event => […])` to hear an event of shared, or `share(OwnEvent, event => […])` to share an event of notes."]
    ]);
  });

  test("in the backend, react starts from an event of the context and gives its inputs", () => {
    const files = { [contextMap]: `${BACKEND_MAP_IMPORTS}import { Title } from "#context/domain/value-object/Title.js";\n\nexport default [react(NoteAdded, () => [new AddNoteCommand()]), react(NotePosted, () => [new AddNoteCommand()]), react(Title, () => []), react(NoteAdded, () => [new NotePosted()])];\n` };
    expect(messagesWith(files)).toEqual([
      ["context-map-line-direction", "The line `react(NotePosted, …)` starts from NotePosted, an event of shared, but react(…) starts from an event of notes: this line never runs. Write it `when(NotePosted, …)` to hear NotePosted, or start it from an event of src/backend/notes/domain/event/."],
      ["context-map-line-direction", "The line `react(Title, …)` starts from Title, which is not an event of notes: this line never runs. Start it from an event of src/backend/notes/domain/event/."],
      ["context-map-line-direction", "The line `react(NoteAdded, …)` gives NotePosted, which is not an input DTO of notes, but react(…) gives what its context reacts to. Give an input DTO of src/backend/notes/command/ or src/backend/notes/query/ instead."]
    ]);
  });

  test("in the frontend, when gives the events of the context; a line may build the values of the domain that its events take", () => {
    const imports = `${FRONTEND_MAP_IMPORTS}import { Label } from "#frontend-shared/domain/value-object/Label.js";\n`;
    expect(messagesWith({ [frontendMap]: `${imports}\nexport default [when(LabelChosen, () => [new LabelChosen(), new NotesRequested(new Label("a"))]), share(NoteLabelChosen, () => [new LabelChosen()])];\n` })).toEqual([
      ["context-map-line-direction", "The line `when(LabelChosen, …)` gives LabelChosen, which is not an event of notes, but when(…) gives what its context reacts to. Give an event of src/frontend/notes/event/ instead."]
    ]);
  });

  test("a context may hear the event of shared that it shares", () => {
    expect(messagesWith(alertsFiles)).toEqual([]);
  });

  test("a cycle across several context maps is refused, at the line of the first map", () => {
    const notes = `${FRONTEND_MAP_IMPORTS}import { ThemeAsked } from "#frontend-shared/event/ThemeAsked.js";\n\nexport default [when(ThemeAsked, () => [new NoteLabelChosen()]), share(NoteLabelChosen, () => [new LabelChosen()])];\n`;
    expect(checkWith({ ...alertsFiles, [frontendMap]: notes }).map(({ rule, file, line, message }) => [rule, file, line, message])).toEqual([[
      "context-maps-without-cycle",
      alertsMap,
      6,
      "The context maps of the frontend make a cycle of events, AlertShown → ThemeAsked → NoteLabelChosen → LabelChosen → AlertShown, which the buses would carry without end, and the page would stop. Remove one of its lines: AlertShown → ThemeAsked in src/frontend/alerts/context-map.ts, or ThemeAsked → NoteLabelChosen in src/frontend/notes/context-map.ts, or NoteLabelChosen → LabelChosen in src/frontend/notes/context-map.ts, or LabelChosen → AlertShown in src/frontend/alerts/context-map.ts."
    ]]);
  });
  test("the backend shows no cycle: it goes through a handler", () => {
    expect(violationsWith(backendMapOf("when(UserJoined, () => [new AddNoteCommand()]), share(NoteAdded, () => [new NotePosted()]), share(NoteAdded, () => [new UserJoined()])"))).toEqual([]);
  });
});

describe("the context shared of the frontend", () => {
  test("its components need the marko.json of the frontend, which gives Marko the folder of their tags", () => {
    const bare = folderWith({});
    const sources = Object.entries(project).map(([path, text]) => ({ path, text }));

    try {
      expect(checkArchitecture(bare, sources, rules).violations.map(({ rule, file, message }) => [rule, file, message])).toEqual([[
        "shared-components-are-tags",
        "src/frontend/marko.json",
        'src/frontend/marko.json is missing, so the contexts cannot place them by their tag. Write `{ "tags-dir": "./shared/presentation/component" }` in src/frontend/marko.json.'
      ]]);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("a marko.json that gives another folder of tags is not enough", () => {
    const other = folderWith({ "src/frontend/marko.json": '{ "tags-dir": ["./tags"] }\n', "src/frontend/tags/keep": "" });
    const sources = Object.entries(project).map(([path, text]) => ({ path, text }));

    try {
      expect(checkArchitecture(other, sources, rules).violations.map(({ rule, file, message }) => [rule, file, message])).toEqual([[
        "shared-components-are-tags",
        "src/frontend/marko.json",
        'src/frontend/marko.json does not give Marko the folder of the components of shared, so the contexts cannot place them by their tag. Write `{ "tags-dir": "./shared/presentation/component" }` in src/frontend/marko.json.'
      ]]);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  test("a marko.json that gives the folder of the components among others is enough", () => {
    const both = folderWith({
      "src/frontend/marko.json": '{ "tags-dir": ["./tags", "shared/presentation/component/"] }\n',
      "src/frontend/tags/keep": "",
      "src/frontend/shared/presentation/component/badge/index.marko": BADGE
    });
    const sources = Object.entries(project).map(([path, text]) => ({ path, text }));

    try {
      expect(checkArchitecture(both, sources, rules).violations).toEqual([]);
    } finally {
      rmSync(both, { recursive: true, force: true });
    }
  });

  test("a project without components in shared needs no marko.json", () => {
    const bare = folderWith({});
    const sources = Object.entries(project).filter(([path]) => !path.startsWith("src/frontend/shared/presentation/")).map(([path, text]) => ({ path, text }));
    const withoutBadge = sources.map(source => source.path.endsWith("NoteLabel.marko") ? { ...source, text: "<span>Note</span>\n" } : source);

    try {
      expect(checkArchitecture(bare, withoutBadge, rules).violations).toEqual([]);
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("is a context as the others: its store, its use cases, its views and its components", () => {
    expect(violationsWith({
      "src/frontend/shared/presentation/store/sharedStore.ts": "export default {};\n",
      "src/frontend/shared/presentation/view/label-picker/LabelPicker.marko": '<button onClick() { frontendOf($global, "shared"); }>Choisir</button>\n',
      "src/frontend/shared/domain/entity/Choice.ts": "export class Choice {}\n"
    })).toEqual([]);
  });

  test("imports no context: the contexts import it", () => {
    const badge = "src/frontend/shared/presentation/component/badge/Badge.marko";
    expect(violationsWith({ [badge]: 'import "#frontend/notes/domain/entity/Note.js";\n\n<strong/>\n' })).toEqual([["contexts-isolated", badge]]);
  });

  test("a context of the frontend reaches it with #frontend-shared/: #shared/ leads to the context shared of the backend", () => {
    const component = "src/frontend/notes/presentation/component/note-label/NoteLabel.marko";
    expect(violationsWith({ [component]: 'import "#shared/domain/value-object/Label.js";\n\n<p>Notes</p>\n' })).toEqual([["sides-apart", component]]);
  });

  test("the domain of a context does not import its components: the layers of shared are those of a context", () => {
    const entity = "src/frontend/notes/domain/entity/Note.ts";
    expect(violationsWith({ [entity]: 'import "#frontend-shared/presentation/component/badge/badge.js";\n\nexport class Note {}\n' })).toEqual([["domain-imports-no-presentation", entity]]);
  });
});

describe("the files out of the sides", () => {
  const view = "src/frontend/notes/presentation/view/notes-count/NotesCount.marko";

  test("a template of a folder of tags at the root of src, which a view places by its tag, breaks sides-hold-contexts: no other rule reads it", () => {
    expect(violationsWith({ "src/tags/evil.marko": EVIL, [view]: "<evil/>\n" })).toEqual([["sides-hold-contexts", "src/tags/evil.marko"]]);
  });

  test("a file of src out of the sides and the routes breaks sides-hold-contexts, a test too", () => {
    expect(violationsWith({ "src/lib/helpers.test.ts": "test();\n" })).toEqual([["sides-hold-contexts", "src/lib/helpers.test.ts"]]);
  });
});

describe("the globs", () => {
  const view = "src/frontend/notes/presentation/view/notes-block/stores.ts";
  const alerts = { "src/frontend/alerts/di.ts": "export default () => {};\n", "src/frontend/alerts/presentation/store/alertsStore.ts": "export default {};\n" };

  test("a view that loads the stores of every context with import.meta.glob imports those of the other contexts: it breaks contexts-isolated", () => {
    expect(violationsWith({ ...alerts, [view]: 'export const stores = import.meta.glob("/src/frontend/*/presentation/store/*.ts");\n' }))
      .toEqual([["contexts-isolated", view]]);
  });

  test("a glob of the files of its own context imports them as an import does", () => {
    expect(violationsWith({ ...alerts, [view]: 'export const stores = import.meta.glob("/src/frontend/notes/presentation/store/*.ts");\n' })).toEqual([]);
  });

  test("a glob that goes up a folder breaks imports-by-shortcut, as an import does", () => {
    expect(violationsWith({ [view]: 'export const styles = import.meta.glob("../notes-block/*.scss");\n' })).toEqual([["imports-by-shortcut", view]]);
  });

  test("a glob that goes up into the other views imports them: it breaks views-import-no-view too", () => {
    expect(violationsWith({ [view]: 'export const blocks = import.meta.glob("../*/*.marko");\n' })).toEqual([["imports-by-shortcut", view], ["views-import-no-view", view]]);
  });
});

describe("the shortcuts", () => {
  test("a shortcut that neither CAITS nor the project gives breaks only imports-by-shortcut, also in a layer with a list of packages", () => {
    expect(violationsWith({ [entity]: 'import "#users/domain/entity/User.js";\n\nexport class Note {}\n' })).toEqual([["imports-by-shortcut", entity]]);
  });

  test("a shortcut of the project leads to its folder: the rules read the file that it imports", () => {
    const root = folderWith({
      "package.json": JSON.stringify({ imports: { "#component/*": "./src/routes/_frontend/component/*" } }),
      "src/frontend/marko.json": '{ "tags-dir": "./shared/presentation/component" }\n',
      "src/frontend/shared/presentation/component/badge/index.marko": BADGE
    });
    const view = "src/frontend/notes/presentation/view/notes-count/NotesCount.marko";
    const files = { ...project, "src/routes/_frontend/component/Logo.marko": "<svg/>\n", [view]: 'import Logo from "#component/Logo.marko";\n\n<Logo/>\n' };

    try {
      expect(checkArchitecture(root, Object.entries(files).map(([path, text]) => ({ path, text })), rules, allowed).violations.map(({ rule, file }) => [rule, file]))
        .toEqual([["contexts-without-routes", view]]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
