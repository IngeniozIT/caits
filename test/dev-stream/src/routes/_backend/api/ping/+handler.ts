import { controller } from "@ingenioz-it/caits/di/backend";
import { PingHttpController } from "../../../../backend/pings/command/ping/ping.http.controller.js";

export const GET = (context: { readonly request: Request }): Promise<Response> => controller(PingHttpController).handle(context.request);
