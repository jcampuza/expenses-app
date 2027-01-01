import { httpRouter } from "convex/server";
import { server, trialEnabled } from "./mcp";

const http = httpRouter();
if (trialEnabled()) server.registerRoutes(http);
export default http;
