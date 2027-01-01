/** `/api/workspace/connection`: a person connects their own Claude, or ends it. */
import { okResponse } from "@/lib/video/production/api/http";
import { authorize, run } from "@/lib/video/production/api/handlers";
import { resolveAppOrigin } from "@/lib/request-origin";
import { connect, connectionView, disconnect, WORKSPACE_SERVER } from "./connection";

export const readConnection = (request: Request): Promise<Response> =>
  run(async () => {
    await authorize(request, null, { human: true });
    return okResponse({ ...(await connectionView()) });
  });

export const makeConnection = (request: Request): Promise<Response> =>
  run(async () => {
    await authorize(request, null, { human: true });
    const key = await connect();
    const command = `claude mcp add --transport http --scope user ${WORKSPACE_SERVER} ${resolveAppOrigin(request)}/api/workspace/mcp --header "Authorization: Bearer ${key}"`;
    return okResponse({ ...(await connectionView()), command });
  });

export const endConnection = (request: Request): Promise<Response> =>
  run(async () => {
    await authorize(request, null, { human: true });
    await disconnect();
    return okResponse({ ...(await connectionView()) });
  });
