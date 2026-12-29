import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
const password = "StudyEaseDemo123!";
const apiPath = (path: string) =>
  process.env.PLAYWRIGHT_API_BASE_URL
    ? new URL(path, process.env.PLAYWRIGHT_API_BASE_URL).toString()
    : path;
async function login(page: import("@playwright/test").Page, email: string) {
  await page.goto("/login");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Sign in" }).click();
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
