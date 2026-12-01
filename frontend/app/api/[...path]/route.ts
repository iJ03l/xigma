import { env } from "cloudflare:workers";

async function proxyToGoWorker(request: Request): Promise<Response> {
  const apiBinding = (env as unknown as { API?: { fetch: typeof fetch } }).API;
  if (apiBinding) {
    return apiBinding.fetch(request);
  }
  const url = new URL(request.url);
  const fallbackBase = process.env.NEXT_PUBLIC_API_URL ?? "http://127.0.0.1:8787";
  const target = new URL(url.pathname + url.search, fallbackBase);
  return fetch(new Request(target, request));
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
