import { _electron as electron, expect, test, type Locator, type Page } from "@playwright/test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { desktopExecutablePath } from "./desktop-app";
import { openSettingsWindow } from "./settings-panel";

const root = resolve(".tmp", "recent-scroll-desktop");

/** Scroll position, selected row and one row's viewport offset in the event grid. */
const snapshot = (grid: Locator, id: string) =>
  grid.evaluate((element, id) => {
    const row = id ? element.querySelector(`[data-event-id="${CSS.escape(id)}"]`) : null;
    const indicator = element.querySelector('[data-loading-position="older"]');
    const top = element.getBoundingClientRect().top;
    return {
      header: element.querySelector(".log-table-header")?.getBoundingClientRect().height ?? 0,
      rows: Number(element.getAttribute("aria-rowcount")),
      scrollTop: element.scrollTop,
      bottom: element.scrollHeight - element.clientHeight,
      current: element.querySelector('[data-current="true"]')?.getAttribute("data-event-id") ?? null,
      rowOffset: row ? row.getBoundingClientRect().top - top : null,
      indicatorTop: indicator ? indicator.getBoundingClientRect().top - top : null,
      indicatorBottom: indicator ? indicator.getBoundingClientRect().bottom - top : null,
    };
  }, id);

async function setMaximumEvents(page: Page, value: string, newestFirst = false) {
  await openSettingsWindow(page);
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  await dialog.getByRole("tab", { name: "Preferences", exact: true }).click();
  const maximum = dialog.getByLabel("Maximum events per view", { exact: true });
  await maximum.click();
  await page.keyboard.press("ControlOrMeta+A");
  await maximum.pressSequentially(value);
  await page.keyboard.press("Tab");
  if (newestFirst) {
    await dialog.getByRole("combobox", { name: "Default time order", exact: true }).click();
    await page.getByRole("option", { name: "Newest first", exact: true }).click();
  }
  await dialog.getByRole("button", { name: "Close settings" }).click();
}

/** Starts the offline app with each page in flight long enough to see its bar. */
async function launch(directory: string) {
  const environment: Record<string, string> = {};
  for (const name of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "COMSPEC"])
    if (process.env[name]) environment[name] = process.env[name]!;
  const packaged = process.env.EXPLORER_DESKTOP_PACKAGED === "1";
  return electron.launch({
    executablePath: packaged ? desktopExecutablePath() : undefined,
    args: [...(packaged ? [] : [process.cwd()]), "--offline-verification", "--background-verification", "--disable-background-networking"],
    env: {
      ...environment,
      EXPLORER_TEST_USER_DATA: directory,
      USERPROFILE: directory,
      LOCALAPPDATA: directory,
      APPDATA: directory,
      AWS_CONFIG_FILE: join(directory, "missing"),
      AWS_SHARED_CREDENTIALS_FILE: join(directory, "missing"),
      AWS_EC2_METADATA_DISABLED: "true",
      EXPLORER_TEST_QUERY_DELAY_MS: "1200",
    },
  });
}

test("Recent newest first opens at the top and loads older pages below the rows", async () => {
  test.setTimeout(180000);
  await mkdir(root, { recursive: true });
  const directory = await mkdtemp(join(root, "case-"));
  const app = await launch(directory);
  try {
    const page = await app.firstWindow();
    await (await page.context().newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: true });
    await expect(page.locator('.query-status[data-query-state="complete"]')).toBeAttached();
    await setMaximumEvents(page, "400", true);
    const grid = page.locator(".viewer-scroll");
    const fixture = (index: number) =>
      JSON.stringify(["offline", `fixture:/aws/lambda/orders-api:${index}`]);
    const state = async (id = "") => {
      const result = await snapshot(grid, id);
      const height = await grid.evaluate((element) => element.clientHeight);
      return { ...result, height };
    };
    await page.getByTestId("run-query").click();
    await expect.poll(async () => (await state()).current, { timeout: 10000 }).toBe(fixture(539));
    for (let check = 0; check < 3; check++) {
      expect((await state()).scrollTop).toBe(0);
      await page.waitForTimeout(250);
    }
    await grid.focus();
    // The first End only moves to the oldest loaded row; End there loads.
    await page.keyboard.press("End");
    await expect.poll(async () => (await state()).current).toBe(fixture(440));
    await page.waitForTimeout(800);
    expect((await state()).indicatorTop).toBeNull();
    expect((await state()).rows).toBe(100);
    const pageBelow = async (trigger: () => Promise<void>, last: number) => {
      const before = await state(fixture(last));
      await trigger();
      await expect.poll(async () => (await state()).indicatorTop).not.toBeNull();
      const loading = await state(fixture(last));
      // The bar opens below the last row, in view.
      expect(loading.indicatorBottom!).toBeLessThanOrEqual(loading.height + 1);
      expect(loading.indicatorTop!).toBeGreaterThan(loading.header);
      await expect.poll(async () => (await state()).indicatorTop, { timeout: 10000 }).toBeNull();
      await expect.poll(async () => (await state()).rows).toBe(Math.min(before.rows + 100, 400));
      // Appended rows leave the rows on screen where they were.
      const landed = await state(fixture(last));
      expect(Math.abs(landed.rowOffset! - loading.rowOffset!)).toBeLessThanOrEqual(1);
      await expect(grid.locator(`[data-event-id='${fixture(last - 1)}']`)).toBeAttached();
    };
    await pageBelow(() => page.keyboard.press("End"), 440);
    // Mouse wheel to the very bottom.
    await grid.hover();
    await pageBelow(() => page.mouse.wheel(0, 100000), 340);
  } finally {
    await app.close();
    if (!resolve(directory).startsWith(root + sep + "case-")) throw new Error("Unsafe test cleanup path");
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

for (const wrap of [false, true])
  test(`Recent${wrap ? " (wrapped rows)" : ""} opens at the newest row and keeps rows steady while older pages load`, async () => {
    test.setTimeout(180000);
    await mkdir(root, { recursive: true });
    const directory = await mkdtemp(join(root, "case-"));
    const environment: Record<string, string> = {};
    for (const name of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "COMSPEC"])
      if (process.env[name]) environment[name] = process.env[name]!;
    const packaged = process.env.EXPLORER_DESKTOP_PACKAGED === "1";
    const app = await electron.launch({
      executablePath: packaged ? desktopExecutablePath() : undefined,
      args: [...(packaged ? [] : [process.cwd()]), "--offline-verification", "--background-verification", "--disable-background-networking"],
      env: {
        ...environment,
        EXPLORER_TEST_USER_DATA: directory,
        USERPROFILE: directory,
        LOCALAPPDATA: directory,
        APPDATA: directory,
        AWS_CONFIG_FILE: join(directory, "missing"),
        AWS_SHARED_CREDENTIALS_FILE: join(directory, "missing"),
        AWS_EC2_METADATA_DISABLED: "true",
        // Keeps each page in flight long enough to observe the loading bar.
        EXPLORER_TEST_QUERY_DELAY_MS: "1200",
      },
    });
    try {
      const page = await app.firstWindow();
      await (await page.context().newCDPSession(page)).send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await expect(page.locator('.query-status[data-query-state="complete"]')).toBeAttached();
      // 400 events per view loads Recent pages of 100 rows (events 440–539 first).
      await setMaximumEvents(page, "400");
      if (wrap) await page.getByRole("button", { name: "Toggle line wrap" }).click();
      const grid = page.locator(".viewer-scroll");
      // Event IDs are scoped to their connection: ["offline", "fixture:<group>:<n>"].
      const fixture = (index: number) =>
        JSON.stringify(["offline", `fixture:/aws/lambda/orders-api:${index}`]);
      await page.getByTestId("run-query").click();
      // The run clears the previous rows while its first page is in flight.
      await expect.poll(async () => (await snapshot(grid, "")).bottom).toBe(0);

      // Initial position: newest event selected, scrolled fully to the bottom, and it stays there.
      await expect
        .poll(async () => {
          const state = await snapshot(grid, "");
          return state.bottom > 0 && state.current;
        }, { timeout: 10000 })
        .toBe(fixture(539));
      for (let check = 0; check < 3; check++) {
        const initial = await snapshot(grid, "");
        expect(initial.bottom).toBeGreaterThan(0);
        expect(Math.abs(initial.scrollTop - initial.bottom)).toBeLessThanOrEqual(1);
        expect(initial.current).toBe(fixture(539));
        await page.waitForTimeout(250);
      }

      /**
       * A trigger at the top shows the loading bar at once, in view below the
       * header; once the page lands the previously first loaded row is the top
       * visible row.
       */
      const pageFromTop = async (trigger: () => Promise<void>, first: number) => {
        const id = fixture(first);
        const before = await snapshot(grid, id);
        await trigger();
        await expect.poll(async () => (await snapshot(grid, id)).indicatorTop).not.toBeNull();
        const loading = await snapshot(grid, id);
        expect(loading.scrollTop).toBe(0);
        expect(Math.abs(loading.indicatorTop! - loading.header)).toBeLessThanOrEqual(1);
        await expect.poll(async () => (await snapshot(grid, id)).indicatorTop, { timeout: 10000 }).toBeNull();
        // 400 events per view: beyond it the newest events are released.
        await expect.poll(async () => (await snapshot(grid, id)).rows).toBe(Math.min(before.rows + 100, 400));
        await expect.poll(async () => (await snapshot(grid, id)).rowOffset).not.toBeNull();
        for (let check = 0; check < 4; check++) {
          const settled = await snapshot(grid, id);
          expect(settled.scrollTop).toBeGreaterThan(0);
          expect(Math.abs(settled.rowOffset! - settled.header)).toBeLessThanOrEqual(1);
          await page.waitForTimeout(200);
        }
      };
      await grid.focus();
      // The first Home only moves to the first loaded row; Home there loads.
      await page.keyboard.press("Home");
      await expect.poll(async () => (await snapshot(grid, "")).current).toBe(fixture(440));
      await page.waitForTimeout(800);
      expect((await snapshot(grid, "")).indicatorTop).toBeNull();
      expect((await snapshot(grid, "")).rows).toBe(100);
      await pageFromTop(() => page.keyboard.press("Home"), 440);
      // Scrolling near the top, but not to the very top, does not load.
      await grid.evaluate((element) => { element.scrollTop = 40; });
      await page.waitForTimeout(1500);
      expect((await snapshot(grid, "")).indicatorTop).toBeNull();
      expect((await snapshot(grid, "")).rows).toBe(200);
      // Mouse wheel to the very top.
      await grid.hover();
      await pageFromTop(() => page.mouse.wheel(0, -100000), 340);
      // Up onto the first row only moves the selection; Up on it loads.
      // A click (user input) ends the post-load hold before the scripted
      // scroll; a wheel would also mark the next scroll as user scrolling.
      await grid.locator(".virtual-event .log-cell").first().click();
      await grid.evaluate((element) => { element.scrollTop = 30; });
      await grid.locator(`[data-event-id='${fixture(241)}'] .log-cell`).first().click();
      await page.keyboard.press("ArrowUp");
      await page.waitForTimeout(800);
      expect((await snapshot(grid, "")).current).toBe(fixture(240));
      expect((await snapshot(grid, "")).indicatorTop).toBeNull();
      await pageFromTop(() => page.keyboard.press("ArrowUp"), 240);
      // PageUp with fewer rows above the selection than a page.
      await grid.locator(".virtual-event .log-cell").first().click();
      await grid.evaluate((element) => { element.scrollTop = 120; });
      await pageFromTop(async () => {
        await grid.locator(`[data-event-id='${fixture(143)}'] .log-cell`).first().click();
        await page.keyboard.press("PageUp");
        await page.keyboard.press("PageUp");
      }, 140);
      if (wrap) return;

      // Live keeps loading earlier Recent pages, then Recent continues after Stop.
      const status = page.locator(".query-status");
      const rows = async () => (await snapshot(grid, "")).rows;
      await page.getByTestId("run-query").click();
      await expect.poll(rows, { timeout: 10000 }).toBe(100);
      await expect(status).toHaveAttribute("data-query-state", "complete");
      await page.getByRole("button", { name: "Live", exact: true }).click();
      await expect(status).toHaveAttribute("data-live-state", "streaming");
      await grid.focus();
      for (let pageNumber = 1; pageNumber <= 2; pageNumber++) {
        const before = await rows();
        await page.keyboard.press("Home");
        await page.keyboard.press("Home");
        await expect.poll(async () => (await snapshot(grid, "")).indicatorTop).not.toBeNull();
        await expect.poll(rows, { timeout: 10000 }).toBeGreaterThanOrEqual(before + 100);
        await expect.poll(async () => (await snapshot(grid, "")).indicatorTop).toBeNull();
        await expect(status).toHaveAttribute("data-live-state", "streaming");
      }
      await page.getByRole("button", { name: "Stop Live", exact: true }).click();
      await expect(status).not.toHaveAttribute("data-live-state", "streaming");
      const stopped = await rows();
      await grid.focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("Home");
      await expect.poll(rows, { timeout: 10000 }).toBe(Math.min(stopped + 100, 400));
    } finally {
      await app.close();
      if (!resolve(directory).startsWith(root + sep + "case-")) throw new Error("Unsafe test cleanup path");
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });
