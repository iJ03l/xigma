import { env } from "cloudflare:workers";

async function proxyToGoWorker(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const headers = new Headers();
    const contentType = request.headers.get("content-type");
    if (contentType) headers.set("content-type", contentType);
    const accept = request.headers.get("accept");
    if (accept) headers.set("accept", accept);

    const init: RequestInit = {
      method: request.method,
      headers,
    };
    if (request.method !== "GET" && request.method !== "HEAD") {
      init.body = await request.arrayBuffer();
    }

    const apiBinding = (env as unknown as { API?: { fetch: (req: Request) => Promise<Response> } }).API;
    let res: Response;
    if (apiBinding) {
      const targetUrl = `https://xigma-api.internal${url.pathname}${url.search}`;
      res = await apiBinding.fetch(new Request(targetUrl, init));
    } else {
      const fallbackBase = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8787";
      const target = new URL(url.pathname + url.search, fallbackBase);
      res = await fetch(new Request(target.toString(), init));
    }
    return new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: new Headers(res.headers),
    });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : String(err) },
      { status: 502 }
    );
  }
}

export async function GET(request: Request) {
  return proxyToGoWorker(request);
}

export async function POST(request: Request) {
  return proxyToGoWorker(request);
}

export async function OPTIONS(request: Request) {
  return proxyToGoWorker(request);
}
