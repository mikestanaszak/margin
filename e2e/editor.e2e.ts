import { expect, test, type Page } from "@playwright/test";

const editor = (page: Page) => page.locator(".cm-content");
const diskBody = (page: Page, title: string) =>
  page.evaluate((title) => window.marginTest.note(title)?.body, title);

test.beforeEach(async ({ page }) => {
  await page.addInitScript({ path: "e2e/tauri-mock.js" });
  await page.goto("/");
  await page.getByText("Welcome", { exact: true }).first().click();
  await page.getByRole("button", { name: "Edit view" }).click();
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
});

test("typing autosaves the note to disk", async ({ page }) => {
  await page.keyboard.type("\nA second paragraph.");
  await expect.poll(() => diskBody(page, "Welcome")).toContain(
    "Start writing.\n\nA second paragraph.",
  );
});

test("Enter on a closing code fence stays a closing fence", async ({ page }) => {
  await page.keyboard.type("\n```ts");
  await expect(page.locator(".cm-tooltip-autocomplete")).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.type("\nconst a = 1;\n```");
  await page.waitForTimeout(500); // Pause like a writer before pressing Enter.
  await expect(page.locator(".cm-tooltip-autocomplete")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await page.keyboard.type("after");
  await expect.poll(() => diskBody(page, "Welcome")).toContain(
    "```ts\nconst a = 1;\n```\nafter",
  );
});

test("a slow autosave does not raise a false conflict", async ({ page }) => {
  // Hold the save past the 2.5 s external-change check: the file is already
  // written, but the save has not reported back.
  await page.evaluate(() => (window.marginTest.saveDelayMs = 60_000));
  await page.keyboard.type("\nTyped while saving.");
  await expect.poll(() => page.evaluate(() => window.marginTest.saves)).toBe(1);
  await page.waitForTimeout(3000);
  await expect(page.getByText("This note changed outside the app")).toHaveCount(0);
  await expect(editor(page)).toContainText("Typed while saving.");
});

test("an outside edit reloads a clean note", async ({ page }) => {
  await page.evaluate(() =>
    window.marginTest.write("/library/Welcome.md", "# Welcome\n\nEdited elsewhere.\n"),
  );
  await expect(editor(page)).toContainText("Edited elsewhere.");
  await expect(page.getByText("This note changed outside the app")).toHaveCount(0);
});

test("an outside edit over unsaved typing asks which version to keep", async ({ page }) => {
  await page.evaluate(() =>
    window.marginTest.write("/library/Welcome.md", "# Welcome\n\nEdited elsewhere.\n"),
  );
  await page.keyboard.type("\nMine.");
  await expect(page.getByText("This note changed outside the app")).toBeVisible();
});

test("selecting text opens no pop-up, and Bold wraps it", async ({ page }) => {
  await page.keyboard.type("\nbold me");
  await page.keyboard.press("Shift+Home");
  await expect(page.locator(".cm-tooltip, [role=toolbar]:not(.editor-tools)")).toHaveCount(0);
  await page.getByRole("button", { name: /^Bold/ }).click();
  await expect(editor(page)).toContainText("**bold me**");
});

test("[[ suggests note titles", async ({ page }) => {
  await page.keyboard.type("\nSee [[Ide");
  await expect(page.locator(".cm-tooltip-autocomplete")).toContainText("Ideas");
  // CodeMirror ignores Enter for a moment after the list updates.
  await page.waitForTimeout(300);
  await page.keyboard.press("Enter");
  await expect(editor(page)).toContainText("See [[Ideas]]");
});

declare global {
  interface Window {
    marginTest: {
      saveDelayMs: number;
      saves: number;
      note: (title: string) => { body: string } | undefined;
      write: (path: string, body: string) => void;
    };
  }
}

test("clicking a missing [[link]] in Preview creates that note", async ({ page }) => {
  await page.keyboard.type("\nSee [[Fresh idea]].");
  await page.getByRole("button", { name: /^Preview view/ }).click();
  await page.locator(".preview a.missing-note-link").click();
  await expect.poll(() => diskBody(page, "Fresh idea")).toBe("# Fresh idea\n\n");
});

test("restoring an earlier version replaces the note", async ({ page }) => {
  await page
    .getByText("Welcome", { exact: true })
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Version History…" }).click();
  await expect(page.getByText("An earlier draft.")).toBeVisible();
  await page.getByRole("button", { name: "Restore this version" }).click();
  await expect.poll(() => diskBody(page, "Welcome")).toBe(
    "# Welcome\n\nAn earlier draft.\n",
  );
});
