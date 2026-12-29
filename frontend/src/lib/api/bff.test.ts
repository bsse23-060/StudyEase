// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET, PATCH, POST } from "@/app/api/backend/[...path]/route";
const auth = vi.hoisted(() => ({ refresh: "refresh-original" }));
vi.mock("next/headers", () => ({
  cookies: async () => {
    const value = auth.refresh;
    return {
      get: (name: string) => (name === "se_refresh" ? { value } : undefined),
    };
  },
}));

afterEach(() => {
  auth.refresh = "refresh-original";
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("BFF request body replay", () => {
  const context = { params: Promise.resolve({ path: ["auth", "me"] }) };
  it("replays exactly the original bytes when an access refresh is required", async () => {
    const body = JSON.stringify({ full_name: "Updated learner" });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ access: "new-access", refresh: "new-refresh" }),
      )
      .mockResolvedValueOnce(Response.json({ full_name: "Updated learner" }));
    vi.stubGlobal("fetch", fetchMock);
    const response = await PATCH(
      new NextRequest("http://localhost/api/backend/auth/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body,
      }),
      context,
    );
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const attempt of [0, 2]) {
      const init = fetchMock.mock.calls[attempt]![1] as RequestInit;
      expect(new TextDecoder().decode(init.body as ArrayBuffer)).toBe(body);
    }
    expect(
      (fetchMock.mock.calls[2]![1].headers as Headers).get("authorization"),
    ).toBe("Bearer new-access");
    expect(response.cookies.get("se_refresh")?.value).toBe("new-refresh");
  });

  it("shares one rotation across simultaneous expired GET, PATCH and multipart POST requests", async () => {
    let entered = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    const seenBodies: string[] = [];
    const bodyText = JSON.stringify({ full_name: "Parallel learner" });
    const multipart =
      '--boundary\r\nContent-Disposition: form-data; name="title"\r\n\r\nNotes\r\n--boundary--\r\n';
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/auth/token/refresh/")) {
        refreshCalls++;
        return Response.json({
          access: "rotated-access",
          refresh: "rotated-refresh",
        });
      }
      if (!new Headers(init.headers).has("authorization")) {
        entered++;
        if (entered === 3) release();
        await barrier;
        return new Response("{}", { status: 401 });
      }
      expect(new Headers(init.headers).get("authorization")).toBe(
        "Bearer rotated-access",
      );
      if (init.body instanceof ArrayBuffer)
        seenBodies.push(new TextDecoder().decode(init.body));
      return Response.json({ ok: true });
    });
    vi.stubGlobal("fetch", fetchMock);
    const responses = await Promise.all([
      GET(new NextRequest("http://localhost/api/backend/auth/me"), context),
      PATCH(
        new NextRequest("http://localhost/api/backend/auth/me", {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: bodyText,
        }),
        context,
      ),
      POST(
        new NextRequest("http://localhost/api/backend/documents", {
          method: "POST",
          headers: { "content-type": "multipart/form-data; boundary=boundary" },
          body: multipart,
        }),
        { params: Promise.resolve({ path: ["documents"] }) },
      ),
    ]);
    expect(refreshCalls).toBe(1);
    expect(seenBodies.sort()).toEqual([bodyText, multipart].sort());
    for (const response of responses) {
      expect(response.status).toBe(200);
      expect(response.cookies.get("se_refresh")?.value).toBe("rotated-refresh");
    }
  });

  it("never shares rotation across two separate refresh-token identities", async () => {
    let firstStarted!: () => void;
    let releaseBoth!: () => void;
    const first = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const both = new Promise<void>((resolve) => {
      releaseBoth = resolve;
    });
    let initial = 0;
    const exchanges: string[] = [];
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/auth/token/refresh/")) {
        const input = JSON.parse(String(init.body)).refresh as string;
        exchanges.push(input);
        return Response.json({
          access: `access-${input}`,
          refresh: `rotated-${input}`,
        });
      }
      const authorization = new Headers(init.headers).get("authorization");
      if (!authorization) {
        initial++;
        if (initial === 1) firstStarted();
        if (initial === 2) releaseBoth();
        await both;
        return new Response("{}", { status: 401 });
      }
      return Response.json({ authorization });
    });
    vi.stubGlobal("fetch", fetchMock);
    const request = () =>
      GET(new NextRequest("http://localhost/api/backend/auth/me"), context);
    const one = request();
    await first;
    auth.refresh = "another-user";
    const two = request();
    const [a, b] = await Promise.all([one, two]);
    expect(exchanges.sort()).toEqual(["another-user", "refresh-original"]);
    expect(await a.json()).toEqual({
      authorization: "Bearer access-refresh-original",
    });
    expect(await b.json()).toEqual({
      authorization: "Bearer access-another-user",
    });
    expect(a.cookies.get("se_refresh")?.value).toBe("rotated-refresh-original");
    expect(b.cookies.get("se_refresh")?.value).toBe("rotated-another-user");
  });

  it("does not replay cached rotation tokens on a later non-overlapping request", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ access: "new-access", refresh: "new-refresh" }),
      )
      .mockResolvedValueOnce(Response.json({ ok: true }))
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(new Response("{}", { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    const next = () =>
      GET(new NextRequest("http://localhost/api/backend/auth/me"), context);
    expect((await next()).status).toBe(200);
    const rejected = await next();
    expect(rejected.status).toBe(401);
    expect(rejected.cookies.getAll()).toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it("preserves cookies and Retry-After when refresh is rate-limited", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(
        new Response("{}", { status: 429, headers: { "Retry-After": "12" } }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(
      new NextRequest("http://localhost/api/backend/auth/me"),
      context,
    );
    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("12");
    expect(response.cookies.getAll()).toEqual([]);
  });

  it("does not retry a refresh exchange whose response was lost", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(
      new NextRequest("http://localhost/api/backend/auth/me"),
      context,
    );
    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(response.cookies.getAll()).toEqual([]);
  });

  it("returns 503 for a read transport failure without rotating or clearing cookies", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const response = await GET(
      new NextRequest("http://localhost/api/backend/auth/me"),
      context,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      detail: "The API is temporarily unavailable. Please retry.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.cookies.getAll()).toEqual([]);
  });

  it("does not replay an uncertain mutation on transport failure", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const response = await PATCH(
      new NextRequest("http://localhost/api/backend/auth/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ full_name: "Updated learner" }),
      }),
      context,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({
      detail:
        "The API did not return a response. Check whether the change was saved before retrying.",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.cookies.getAll()).toEqual([]);
  });

  it("preserves already rotated cookies if the authorized mutation loses its response", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("{}", { status: 401 }))
      .mockResolvedValueOnce(
        Response.json({ access: "new-access", refresh: "new-refresh" }),
      )
      .mockRejectedValueOnce(new TypeError("fetch failed"));
    vi.stubGlobal("fetch", fetchMock);
    const response = await PATCH(
      new NextRequest("http://localhost/api/backend/auth/me", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ full_name: "Updated learner" }),
      }),
      context,
    );
    expect(response.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(response.cookies.get("se_access")?.value).toBe("new-access");
    expect(response.cookies.get("se_refresh")?.value).toBe("new-refresh");
  });

  it("rejects oversized bytes without a content-length before calling upstream", async () => {
    vi.stubEnv("BFF_MAX_REQUEST_BYTES", "5");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const request = new NextRequest("http://localhost/api/backend/auth/me", {
      method: "POST",
      body: "123456",
    });
    expect(request.headers.get("content-length")).toBeNull();
    const response = await POST(request, context);
    expect(response.status).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
