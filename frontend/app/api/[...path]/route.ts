import { env } from "cloudflare:workers";

async function proxyToGoWorker(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const isCacheableGet =
      request.method === "GET" &&
      (url.pathname === "/api/markets" || url.pathname.endsWith("/polymarket"));

    // Check Cloudflare Edge Cache first for instant (~20ms) responses
    const edgeCache =
      isCacheableGet && typeof caches !== "undefined"
        ? (caches as unknown as { default?: Cache }).default
        : undefined;
    const cacheKey = isCacheableGet ? new Request(url.toString(), { method: "GET" }) : undefined;

    if (edgeCache && cacheKey) {
      const cached = await edgeCache.match(cacheKey);
      if (cached) {
        return new Response(cached.body, {
          status: cached.status,
          statusText: cached.statusText,
          headers: new Headers(cached.headers),
        });
      }
    }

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

    const outHeaders = new Headers(res.headers);
    if (isCacheableGet && res.ok) {
      outHeaders.set("Cache-Control", "public, s-maxage=20, max-age=10, stale-while-revalidate=60");
    }
    const out = new Response(res.body, {
      status: res.status,
      statusText: res.statusText,
      headers: outHeaders,
    });

    if (edgeCache && cacheKey && res.ok) {
      await edgeCache.put(cacheKey, out.clone());
    }
    return out;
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
