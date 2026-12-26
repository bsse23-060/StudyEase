// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PATCH, POST } from "@/app/api/backend/[...path]/route";
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "se_refresh" ? { value: "refresh-original" } : undefined,
  }),
}));

afterEach(() => {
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
