import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { ACCESS, REFRESH, clearTokens, setTokens } from "@/lib/auth/cookies";
const base = () =>
  process.env.DJANGO_API_BASE_URL ?? "http://127.0.0.1:8000/api/v1";
class BodyTooLarge extends Error {}
async function boundedBody(
  request: NextRequest,
  maximum: number,
): Promise<ArrayBuffer | undefined> {
  if (["GET", "HEAD"].includes(request.method) || !request.body) return;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximum) {
        await reader.cancel();
        throw new BodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const buffer = new ArrayBuffer(total);
  const combined = new Uint8Array(buffer);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return buffer;
}
async function forward(
  request: NextRequest,
  path: string,
  body: ArrayBuffer | undefined,
  access?: string,
) {
  const headers = new Headers(request.headers);
  headers.delete("cookie");
  headers.delete("host");
  headers.delete("content-length");
  if (access) headers.set("Authorization", `Bearer ${access}`);
  const upstreamPath = path.endsWith("/") ? path : `${path}/`;
  return fetch(`${base()}/${upstreamPath}${request.nextUrl.search}`, {
    method: request.method,
    headers,
    body,
    cache: "no-store",
    redirect: "manual",
  });
}
async function handler(
  request: NextRequest,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const contentLength = Number(request.headers.get("content-length") ?? 0);
  const configuredMaximum = Number(process.env.BFF_MAX_REQUEST_BYTES);
  const maximum =
    Number.isSafeInteger(configuredMaximum) && configuredMaximum > 0
      ? configuredMaximum
      : 12 * 1024 * 1024;
  const tooLarge = () =>
    NextResponse.json(
      { detail: "Request body is too large." },
      { status: 413 },
    );
  if (contentLength > maximum) return tooLarge();
  // The request stream can only be consumed once. Keep the bounded original
  // bytes for a retry after refresh, including multipart upload boundaries.
  let body: ArrayBuffer | undefined;
  try {
    body = await boundedBody(request, maximum);
  } catch (error) {
    if (error instanceof BodyTooLarge) return tooLarge();
    throw error;
  }
  const path = (await params).path.join("/");
  const jar = await cookies();
  let access = jar.get(ACCESS)?.value;
  let upstream = await forward(request, path, body, access);
  let rotated: { access: string; refresh?: string } | undefined;
  if (upstream.status === 401 && jar.get(REFRESH)?.value) {
    const refresh = jar.get(REFRESH)!.value;
    const tokenResponse = await fetch(`${base()}/auth/token/refresh/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
      cache: "no-store",
    });
    if (tokenResponse.ok) {
      rotated = await tokenResponse.json();
      access = rotated!.access;
      upstream = await forward(request, path, body, access);
    }
  }
  const response = new NextResponse(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type":
        upstream.headers.get("content-type") ?? "application/json",
    },
  });
  if (rotated) setTokens(response, rotated);
  if (upstream.status === 401) clearTokens(response);
  return response;
}
export {
  handler as GET,
  handler as POST,
  handler as PUT,
  handler as PATCH,
  handler as DELETE,
};
