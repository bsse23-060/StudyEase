import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { ACCESS, REFRESH, setTokens } from "@/lib/auth/cookies";
const base = () =>
  process.env.DJANGO_API_BASE_URL ?? "http://127.0.0.1:8000/api/v1";
type Tokens = { access: string; refresh?: string };
type Rotation =
  | { kind: "success"; tokens: Tokens }
  | { kind: "invalid" }
  | { kind: "unavailable"; status: 429 | 503; retryAfter?: string };
type RefreshGroup = {
  users: number;
  result?: Promise<Rotation>;
  expiry: ReturnType<typeof setTimeout>;
};

// Django rotates and blacklists refresh tokens. Requests from the same browser
// overlap (dashboard, navigation, upload), so they must not each spend the same
// token. Scope sharing to active requests in this BFF process only; never cache
// a successful rotation after the last overlapping request finishes.
const refreshGroups = new Map<string, RefreshGroup>();
const MAX_REFRESH_GROUPS = 1024;
const REFRESH_GROUP_MS = 30_000;

async function rotate(refresh: string): Promise<Rotation> {
  try {
    const response = await fetch(`${base()}/auth/token/refresh/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh }),
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    if (response.status === 429)
      return {
        kind: "unavailable",
        status: 429,
        retryAfter: response.headers.get("Retry-After") ?? undefined,
      };
    if (response.status >= 500) return { kind: "unavailable", status: 503 };
    if (!response.ok) return { kind: "invalid" };
    const data = await response.json();
    if (
      typeof data?.access !== "string" ||
      !data.access ||
      typeof data?.refresh !== "string" ||
      !data.refresh
    )
      return { kind: "unavailable", status: 503 };
    return { kind: "success", tokens: data };
  } catch {
    return { kind: "unavailable", status: 503 };
  }
}

function joinRefresh(refresh: string) {
  const key = createHash("sha256").update(refresh).digest("hex");
  let group = refreshGroups.get(key);
  if (!group) {
    if (refreshGroups.size >= MAX_REFRESH_GROUPS)
      return {
        run: async (): Promise<Rotation> => ({
          kind: "unavailable",
          status: 503,
        }),
        done: () => {},
      };
    const expiry = setTimeout(() => {
      if (refreshGroups.get(key) === group) refreshGroups.delete(key);
    }, REFRESH_GROUP_MS);
    expiry.unref();
    group = { users: 0, expiry };
    refreshGroups.set(key, group);
  }
  const active = group;
  active.users += 1;
  return {
    run: () => (active.result ??= rotate(refresh)),
    done: () => {
      if (--active.users === 0) {
        clearTimeout(active.expiry);
        if (refreshGroups.get(key) === active) refreshGroups.delete(key);
      }
    },
  };
}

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
  try {
    return await fetch(`${base()}/${upstreamPath}${request.nextUrl.search}`, {
      method: request.method,
      headers,
      body,
      cache: "no-store",
      redirect: "manual",
    });
  } catch {
    // The API may have received a mutation before the socket closed. Never
    // retry a transport error automatically or imply that nothing was saved.
    // A response also lets the handler persist an already-rotated session.
    const readOnly = ["GET", "HEAD"].includes(request.method);
    return Response.json(
      {
        detail: readOnly
          ? "The API is temporarily unavailable. Please retry."
          : "The API did not return a response. Check whether the change was saved before retrying.",
      },
      { status: 503 },
    );
  }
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
  const refresh = jar.get(REFRESH)?.value;
  // Join before the first upstream request so even a slower 401 can share the
  // rotation with an overlapping faster request.
  const lease = refresh ? joinRefresh(refresh) : undefined;
  try {
    let upstream = await forward(request, path, body, access);
    let rotated: Tokens | undefined;
    if (upstream.status === 401 && lease) {
      const result = await lease.run();
      if (result.kind === "success") {
        rotated = result.tokens;
        access = rotated.access;
        upstream = await forward(request, path, body, access);
      } else if (result.kind === "unavailable") {
        return NextResponse.json(
          {
            detail: "Session refresh is temporarily unavailable. Please retry.",
          },
          {
            status: result.status,
            headers: result.retryAfter
              ? { "Retry-After": result.retryAfter }
              : {},
          },
        );
      }
    }
    const response = new NextResponse(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type":
          upstream.headers.get("content-type") ?? "application/json",
        "Cache-Control": "no-store",
      },
    });
    if (rotated && upstream.status !== 401) setTokens(response, rotated);
    // A stale request can fail after another overlapping request has rotated
    // cookies. Never overwrite a valid new session with a clearing Set-Cookie.
    // Logout remains the explicit server-side revoke/clear path.
    return response;
  } finally {
    lease?.done();
  }
}
export {
  handler as GET,
  handler as POST,
  handler as PUT,
  handler as PATCH,
  handler as DELETE,
};
