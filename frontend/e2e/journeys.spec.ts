import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const password = "StudyEaseDemo123!";
const apiPath = (path: string) =>
  process.env.PLAYWRIGHT_API_BASE_URL
    ? new URL(path, process.env.PLAYWRIGHT_API_BASE_URL).toString()
    : path;
// One worker shares one backend IP; maintain a test-only record of its
// successful sign-ins. The forced-refresh journey needs several additional
// token requests, which cannot safely be replayed if a mutation is ambiguous.
const signInTimes: number[] = [];
async function reserveRefreshWindow() {
  const now = Date.now();
  const recent = signInTimes.filter((at) => now - at < 60_000);
  if (recent.length < 4) return;
  // Reserve a fresh default per-minute window once, only in a busy suite.
  const delay = 61_000 - (now - recent[recent.length - 1]!);
  test.setTimeout(test.info().timeout + delay);
  await new Promise((resolve) => setTimeout(resolve, delay));
}
async function login(page: import("@playwright/test").Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  const submit = async () => {
    const [response] = await Promise.all([
      page.waitForResponse(
        (r) =>
          new URL(r.url()).pathname === "/api/auth/login" &&
          r.request().method() === "POST",
      ),
      page.getByRole("button", { name: "Sign in" }).click(),
    ]);
    return response;
  };
  let response = await submit();
  // The isolated suite shares one client IP. Respect the real default 10/min
  // auth window rather than disabling it or retrying unrelated login errors.
  if (response.status() === 429) {
    const seconds = Number(response.headers()["retry-after"] ?? 60);
    expect(Number.isFinite(seconds) && seconds >= 0 && seconds <= 60).toBe(
      true,
    );
    const waitMs = (seconds + 1) * 1000;
    test.setTimeout(test.info().timeout + waitMs);
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    response = await submit();
  }
  expect(response.ok(), `Sign-in returned HTTP ${response.status()}`).toBe(
    true,
  );
  signInTimes.push(Date.now());
  await expect
    .poll(async () =>
      (await page.context().cookies()).some(
        (cookie) => cookie.name === "se_access",
      ),
    )
    .toBe(true);
  const session = await page.request.get("/api/backend/auth/me");
  expect(session.ok()).toBe(true);
  await page.goto("/dashboard");
  await expect(page).toHaveURL((url) => url.pathname === "/dashboard");
}
test("student login and learning journey", async ({ page }) => {
  await login(page, "student1@studyease.local");
  await expect(
    page.getByRole("heading", { name: /Good to see you/ }),
  ).toBeVisible();
  await page.getByRole("link", { name: "My courses" }).first().click();
  await expect(
    page.getByRole("heading", { name: "Keep your momentum" }),
  ).toBeVisible();
});
test("student document and grounded assistant journey", async ({ page }) => {
  await login(page, "student1@studyease.local");
  await page.getByRole("link", { name: "Documents" }).first().click();
  await expect(
    page.getByRole("heading", { name: "Your documents" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Study assistant" }).click();
  await page.getByRole("button", { name: "New conversation" }).click();
  await expect(
    page.getByPlaceholder(/Ask about your study material/),
  ).toBeVisible();
});
test("instructor course-management journey", async ({ page }) => {
  await login(page, "instructor1@studyease.local");
  await page.getByRole("link", { name: "My courses" }).first().click();
  await expect(page.getByRole("heading", { name: "My courses" })).toBeVisible();
  await page.getByRole("link", { name: "Create course" }).click();
  await expect(page.getByLabel("Course title")).toBeVisible();
});
test("cross-instructor course edit is denied", async ({ page, request }) => {
  const auth = await request.post(apiPath("/api/v1/auth/token/"), {
    data: { email: "instructor2@studyease.local", password },
  });
  const token = (await auth.json()).access;
  const meResponse = await request.get(apiPath("/api/v1/auth/me/"), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const instructor2 = (await meResponse.json()) as { id: number };
  const courses = await request.get(apiPath("/api/v1/courses/"), {
    headers: { Authorization: `Bearer ${token}` },
  });
  const visible = (await courses.json()).results as {
    id: number;
    instructor: number;
  }[];
  const own = visible.filter((course) => course.instructor === instructor2.id);
  test.skip(!own.length, "Seed has no instructor 2 course");
  await login(page, "instructor1@studyease.local");
  await page.goto(`/instructor/builder?course=${own[0]!.id}`);
  await expect(
    page.getByRole("heading", { name: "Course unavailable" }),
  ).toBeVisible();
});
test("login page has no serious automated accessibility violations", async ({
  page,
}) => {
  await page.goto("/login");
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter((v) =>
      ["serious", "critical"].includes(v.impact ?? ""),
    ),
  ).toEqual([]);
});
async function expectAccessible(page: import("@playwright/test").Page) {
  const results = await new AxeBuilder({ page }).analyze();
  expect(
    results.violations.filter((v) =>
      ["serious", "critical"].includes(v.impact ?? ""),
    ),
  ).toEqual([]);
}
test("student completes an atomic quiz and schedule pages are accessible", async ({
  page,
}) => {
  await login(page, "student2@studyease.local");
  const courses = await (await page.request.get("/api/backend/courses")).json();
  const python = courses.results.find(
    (c: { slug: string }) => c.slug === "python-foundations",
  );
  await page.request.post("/api/backend/enrollments", {
    data: { course: python.id },
  });
  const detail = await (
    await page.request.get(`/api/backend/courses/${python.id}`)
  ).json();
  const lesson = detail.modules[0].lessons[0];
  await page.goto(`/quiz/${lesson.id}`);
  await expect(
    page.getByRole("heading", { name: "Python Lists Check" }),
  ).toBeVisible();
  await page.getByLabel("[]").check();
  await page.getByRole("button", { name: "Review answers" }).click();
  await page.getByRole("button", { name: "Confirm" }).click();
  await expect(
    page.getByRole("heading", { name: "Quiz complete" }),
  ).toBeVisible();
  await expectAccessible(page);
  for (const path of [
    "/dashboard",
    "/courses",
    "/schedule",
    "/documents",
    "/assistant",
  ]) {
    await page.goto(path);
    await expectAccessible(page);
  }
});
test("instructor completion builders have no serious accessibility violations", async ({
  page,
}) => {
  await login(page, "instructor1@studyease.local");
  const me = await (await page.request.get("/api/backend/auth/me")).json();
  const courses = await (
    await page.request.get(`/api/backend/courses?instructor=${me.id}`)
  ).json();
  const course = courses.results.find(
    (c: { slug: string }) => c.slug === "python-foundations",
  );
  for (const path of [
    `/instructor/builder?course=${course.id}`,
    `/instructor/courses/${course.id}/concepts`,
    `/instructor/courses/${course.id}/quizzes`,
    "/instructor/retrieval",
  ]) {
    await page.goto(path);
    await expectAccessible(page);
  }
});

test("expired access refresh replays a profile update and multipart document exactly", async ({
  page,
}) => {
  await reserveRefreshWindow();
  await login(page, "student1@studyease.local");
  const profileResponse = await page.request.get("/api/backend/auth/me");
  expect(
    profileResponse.ok(),
    `Profile GET returned HTTP ${profileResponse.status()}`,
  ).toBe(true);
  const profile = await profileResponse.json();
  // Drop only short-lived access: refresh remains in the browser cookie jar.
  await page.context().clearCookies({ name: "se_access" });
  const expiredCookies = await page.context().cookies();
  expect(
    expiredCookies.some((cookie) => cookie.name === "se_refresh"),
    "Refresh cookie must survive access-cookie removal",
  ).toBe(true);
  expect(
    expiredCookies.some((cookie) => cookie.name === "se_access"),
    "Access cookie must be absent before replay",
  ).toBe(false);
  const change = await page.request.patch("/api/backend/auth/me", {
    data: { full_name: "QA Updated Learner" },
  });
  // Log only the status and presence of retry metadata, not response bodies,
  // cookie values, or credentials. A transient 429/503 is distinct from 401.
  expect(
    change.ok(),
    `Expired-access PATCH returned HTTP ${change.status()} (Retry-After present: ${Boolean(change.headers()["retry-after"])})`,
  ).toBe(true);
  expect((await change.json()).full_name).toBe("QA Updated Learner");
  const restored = await page.request.patch("/api/backend/auth/me", {
    data: { full_name: profile.full_name },
  });
  expect(restored.ok()).toBe(true);

  await page.goto("/documents");
  await expect(
    page.getByRole("heading", { name: "Your documents" }),
  ).toBeVisible();
  await page.getByLabel("Document title").fill("QA Networking Notes");
  await page.getByLabel("Choose file").setInputFiles({
    name: "networking-notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "IPv4 addresses contain 32 bits. IPv6 addresses contain 128 bits. " +
        "For the subnet 192.0.2.0/26, there are 64 address values, and 62 " +
        "ordinary usable host addresses after network and broadcast addresses.",
    ),
  });
  await page.context().clearCookies({ name: "se_access" });
  await page.getByRole("button", { name: "Upload", exact: true }).click();
  const uploadedDocument = page
    .getByRole("link", { name: /QA Networking Notes/ })
    .first();
  await expect(uploadedDocument).toBeVisible();
  await expect(uploadedDocument).toContainText("ready", { timeout: 20_000 });
  await page.goto("/assistant");
  await page.getByRole("button", { name: "New conversation" }).click();
  await page
    .getByRole("textbox", { name: "Ask a question" })
    .fill("How many bits are in an IPv6 address?");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
  await expect(
    page.getByRole("button", { name: /QA Networking Notes/ }).first(),
  ).toBeVisible({
    timeout: 15_000,
  });
  await page
    .getByRole("button", { name: /QA Networking Notes/ })
    .first()
    .click();
  await expect(page.locator("blockquote")).toContainText("128 bits");

  // The restored authenticated LMS, not just the offline planner, must also
  // fit a narrow mobile viewport without horizontal page scrolling.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/dashboard", "/documents", "/assistant", "/schedule"]) {
    await page.goto(path);
    await expect
      .poll(() =>
        page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      )
      .toBe(true);
  }
});

test("flashcard recap survives a lost acknowledgement without double-grading", async ({
  page,
}) => {
  await login(page, "student2@studyease.local");
  const name = "Revision lab " + Date.now();
  const created = await page.request.post("/api/backend/flashcard-decks", {
    data: { name, description: "Synthetic revision fixture", topics: [] },
  });
  expect(created.ok()).toBe(true);
  const deckId = (await created.json()).id;
  try {
    const fixture: [string, string][] = [
      ["What does DNS resolve?", "Names to records, including IP addresses."],
      ["Name the TCP handshake.", "SYN, SYN-ACK, ACK."],
      ["Which layer forwards an IP datagram?", "Network layer."],
    ];
    for (const [question, answer] of fixture) {
      const added = await page.request.post("/api/backend/flashcards", {
        data: { deck: deckId, question, answer },
      });
      expect(added.ok()).toBe(true);
    }
    await page.goto("/flashcards");
    await page.getByRole("button", { name: new RegExp(name) }).click();
    await page.getByRole("button", { name: "Review due" }).click();
    const pane = page.getByRole("region", { name: "Card review" });
    await expect(pane).toContainText("Card 1 of 3");
    const missed = (await pane.getByRole("heading").innerText()).trim();
    const requests: { quality: number; idempotency_key: string }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      "**/api/backend/flashcard-decks/*/cards/*/review",
      async (route) => {
        requests.push(route.request().postDataJSON());
        if (requests.length === 1) {
          const committed = await route.fetch();
          expect(committed.ok()).toBe(true);
          await gate;
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: JSON.stringify({ detail: "Simulated lost acknowledgement" }),
          });
        } else await route.continue();
      },
    );
    await pane.getByRole("button", { name: /Reveal answer/ }).click();
    await page.keyboard.press("1");
    await expect.poll(() => requests.length).toBe(1);
    await page.keyboard.press("4");
    await page.keyboard.press("1");
    await expect(
      pane.getByRole("button", { name: "1", exact: true }),
    ).toBeDisabled();
    release();
    await expect(pane.getByRole("alert")).toContainText("Could not confirm");
    await pane.getByRole("button", { name: "Retry rating 1" }).click();
    await expect(pane).toContainText("Card 2 of 3");
    expect(requests).toHaveLength(2);
    expect(requests[1]).toEqual(requests[0]);
    await pane.getByRole("button", { name: /Reveal answer/ }).click();
    await pane.getByRole("button", { name: "4", exact: true }).click();
    await expect(pane).toContainText("Card 3 of 3");
    await pane.getByRole("button", { name: "Finish session" }).click();
    const summary = page.getByRole("region", { name: "Review summary" });
    await expect(summary).toContainText(
      "Reviewed 2 of 3 · Remembered 1 · Revisit 1",
    );
    await summary.locator("summary").click();
    await expect(summary.locator("details[open]")).toContainText(
      fixture.find(([q]) => q === missed)![1],
    );
    const snapshot = await page.request.get(
      "/api/backend/flashcard-decks/" + deckId,
    );
    expect(snapshot.ok()).toBe(true);
    const cards: { total_reviews: number; correct_reviews: number }[] = (
      await snapshot.json()
    ).cards;
    expect(cards.map((c) => c.total_reviews).sort()).toEqual([0, 1, 1]);
    expect(cards.reduce((n, c) => n + c.correct_reviews, 0)).toBe(1);
    await summary.getByRole("button", { name: "Back to decks" }).click();
    await page.getByRole("button", { name: "Review due" }).click();
    await expect(pane).toContainText("Card 1 of 1");
  } finally {
    await page.request.delete("/api/backend/flashcard-decks/" + deckId);
  }
});
