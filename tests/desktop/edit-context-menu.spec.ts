import {
  _electron as electron,
  expect,
  test,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { desktopExecutablePath } from "./desktop-app";

const root = resolve(".tmp", "edit-context-menu-desktop");
let app: ElectronApplication;
let page: Page;
let directory: string;

test.beforeEach(async () => {
  await mkdir(root, { recursive: true });
  directory = await mkdtemp(join(root, "case-"));
  const environment: Record<string, string> = {};
  for (const name of ["PATH", "SystemRoot", "WINDIR", "TEMP", "TMP", "COMSPEC"])
    if (process.env[name]) environment[name] = process.env[name]!;
  const packaged = process.env.EXPLORER_DESKTOP_PACKAGED === "1";
  app = await electron.launch({
    executablePath: packaged ? desktopExecutablePath() : undefined,
    args: [
      ...(packaged ? [] : [process.cwd()]),
      "--offline-verification",
      "--background-verification",
      "--disable-background-networking",
    ],
    env: {
      ...environment,
      EXPLORER_TEST_USER_DATA: directory,
      USERPROFILE: directory,
      LOCALAPPDATA: directory,
      APPDATA: directory,
      AWS_CONFIG_FILE: join(directory, "missing"),
      AWS_SHARED_CREDENTIALS_FILE: join(directory, "missing"),
      AWS_EC2_METADATA_DISABLED: "true",
    },
  });
  page = await app.firstWindow();
  await (
    await page.context().newCDPSession(page)
  ).send("Emulation.setFocusEmulationEnabled", { enabled: true });
  // An in-memory clipboard keeps the user's clipboard untouched.
  await app.evaluate(({ clipboard }) => {
    let text = "";
    clipboard.writeText = async (value: string) => {
      text = value;
    };
    clipboard.readText = async () => text;
  });
  await expect(
    page.locator('.query-status[data-query-state="complete"]'),
  ).toBeAttached();
});

test.afterEach(async () => {
  await app.close();
  if (!resolve(directory).startsWith(root + sep + "case-"))
    throw new Error("Unsafe test cleanup path");
  await rm(directory, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 100,
  });
});

const clipboard = () => app.evaluate(({ clipboard }) => clipboard.readText());

test("edit fields and labels have the standard edit menu with shortcut hints", async () => {
  const field = page.getByRole("textbox", {
    name: "Search log groups",
    exact: true,
  });
  const menu = page.getByRole("menu", { name: "Edit" });
  const choose = async (name: string) => {
    await field.click({ button: "right" });
    await menu.getByRole("menuitem", { name, exact: false }).click();
    await expect(menu).toHaveCount(0);
  };
  await field.fill("orders");
  await field.press("Control+A");
  await field.click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText([
    /^Undo\s*Ctrl\+Z$/,
    /^Redo\s*Ctrl\+Y$/,
    /^Cut\s*Ctrl\+X$/,
    /^Copy\s*Ctrl\+C$/,
    /^Paste\s*Ctrl\+V$/,
    /^Delete\s*Del(ete)?$/,
    /^Select all\s*Ctrl\+A$/,
  ]);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(field).toBeFocused();
  // Cut, Paste, Undo and Redo edit the field and its history.
  await choose("Cut");
  await expect(field).toHaveValue("");
  expect(await clipboard()).toBe("orders");
  await choose("Paste");
  await expect(field).toHaveValue("orders");
  await choose("Undo");
  await expect(field).toHaveValue("");
  await choose("Redo");
  await expect(field).toHaveValue("orders");
  await choose("Select all");
  await choose("Delete");
  await expect(field).toHaveValue("");
  await choose("Paste");
  await expect(field).toHaveValue("orders");
  // Nothing selected: Cut, Copy and Delete are unavailable.
  await field.click({ button: "right" });
  for (const name of ["Cut", "Copy", "Delete"])
    await expect(
      menu.getByRole("menuitem", { name: new RegExp(`^${name}`) }),
    ).toBeDisabled();
  await page.keyboard.press("Escape");
  // The context menu key opens the menu of the focused field.
  await field.focus();
  await page.keyboard.press("ContextMenu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  // A label offers only Copy.
  await page.getByText("Profile", { exact: true }).click({ button: "right" });
  await expect(menu.getByRole("menuitem")).toHaveText([/^Copy\s*Ctrl\+C$/]);
  await menu.getByRole("menuitem", { name: /^Copy/ }).click();
  expect(await clipboard()).toBe("Profile");
  // Other context menus show their shortcuts too.
  await page.locator(".workspace-tab").first().click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: /^Close tab/ })).toHaveText(
    /Close tab\s*Ctrl\+W/,
  );
});
