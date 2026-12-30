import { handleApi } from "@vbuddy/server/kernel";
import { subscribeWeb } from "@vbuddy/server/events";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ path: string[] }> };

async function dispatch(
  method: string,
  req: Request,
  ctx: Ctx,
  withBody: boolean
): Promise<Response> {
  const segments = (await ctx.params).path;
  const path = "/" + segments.join("/");
  const sse = segments.length === 3 && method === "GET"
    ? path.match(/^\/projects\/([0-9a-f-]{36})\/events$/i)
    : null;
  if (sse) {
    const { stream } = subscribeWeb(sse[1]!);
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  }

  const body = withBody ? await req.text() : undefined;
  const result = await handleApi(method, path, body);
  if (result.stream) {
    return new Response(result.stream, {
      status: result.status,
      headers: result.headers,
    });
  }
  const headers: Record<string, string> = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...(result.headers ?? {}),
  };
  if (result.status === 302 || result.body === null || result.body === undefined) {
    return new Response(null, { status: result.status, headers });
  }
  return new Response(JSON.stringify(result.body), { status: result.status, headers });
}

export async function GET(req: Request, ctx: Ctx) {
  return dispatch("GET", req, ctx, false);
}
export async function POST(req: Request, ctx: Ctx) {
  return dispatch("POST", req, ctx, true);
}
export async function PATCH(req: Request, ctx: Ctx) {
  return dispatch("PATCH", req, ctx, true);
}
