import { problem } from "@ingenioz-it/caits/messaging/Controller";
import { answer } from "@ingenioz-it/caits/messaging/ErrorResponses";
import { StrangerError } from "../domain/error/StrangerError.js";

export default [answer(StrangerError, error => problem(403, "stranger", "Stranger", `The greeter does not greet ${error.person}.`))];
