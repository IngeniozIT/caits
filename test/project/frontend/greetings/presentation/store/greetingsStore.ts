import { defineStore, on } from "@ingenioz-it/caits/state/defineStore";
import type { Loadable } from "@ingenioz-it/caits/state/Loadable";
import { GreetingsLoaded } from "../../event/GreetingsLoaded.js";
import { GreetingsRequested } from "../../event/GreetingsRequested.js";
import { ListGreetingsQuery } from "../../query/list-greetings/list-greetings.dto.js";

export type GreetingsState = { greetings: Loadable<string[]> };

export default defineStore<GreetingsState>({ greetings: { status: "idle" } }, [
  on(GreetingsRequested, { reduce: state => ({ ...state, greetings: { status: "loading" } }), send: () => new ListGreetingsQuery() }),
  on(GreetingsLoaded, { reduce: (state, event) => ({ ...state, greetings: { status: "loaded", data: event.greetings } }) })
]);
