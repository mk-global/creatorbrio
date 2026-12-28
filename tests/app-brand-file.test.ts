/**
 * A brand as one JSON file in the built app (#522): a creator downloads a
 * brand, imports it into a new one and over an existing one, and is told what
 * is wrong with a file without losing what they typed. No provider is reached.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Brand } from "@/types/brand";
import { appBrowser, appBrowserTestMissing, inCi } from "./helpers/app-browser";
import { startBuiltApp, type BuiltApp } from "./helpers/studio-app";

const MISSING = appBrowserTestMissing();
/** Where to keep pictures of the screens, when they are wanted. */
const SHOTS = process.env.CREATORBRIO_TEST_SCREENSHOTS;

const FULL = {
  name: "Second Look",
  colors: { primary: "#101010", secondary: "#202020", accent: "#303030", background: "#FAFAFA", surface: "#EEEEEE" },
  fonts: { heading: "Space Grotesk", body: "Lora" },
  styleKeywords: ["bold", "quiet"],
  narration: { engine: "elevenlabs", voiceId: "voice-june", voiceName: "June Hale", model: "eleven_v4", direction: { energy: "calm", tone: "dry", pitchShift: -2 }, pronunciations: { Nguyen: "win" } },
  playbook: { tone: "Dry.", hooks: "Start with the surprise.", mix: { dialogueSeconds: 60, breathingSeconds: 20, pictures: { dialogue: 20, moving: 20, stills: 30, graphics: 15, other: 15 } }, graphics: { energy: "calm", size: "smaller", kinds: { quote: "never" } }, channelName: "Second Look TV" },
  lessons: [{ text: "Name the person before the clip." }, { text: "End on an image.", example: "The empty chair." }],
};

describe.skipIf(MISSING !== null && !inCi)(`a brand file in the built app${MISSING ? ` (skipped: ${MISSING})` : ""}`, () => {
  let app: BuiltApp;
  let browser: Browser;
  let page: Page;
  let files: string;
  const problems: string[] = [];

  const open = async (at: string) => page.goto(`${app.url}${at}`, { waitUntil: "networkidle0" });
  const press = (name: string) => page.locator(`::-p-aria([name="${name}"][role="button"])`).setTimeout(20_000).click();
  const shows = (text: string) =>
    page.waitForFunction((t) => document.body.innerText.includes(t), { timeout: 20_000 }, text).catch(async () => {
      throw new Error(`"${text}" was not shown; the page says: ${await page.evaluate(() => document.body.innerText)}`);
    });
  const value = (id: string) => page.$eval(`#${id}`, (e) => (e as HTMLInputElement).value);
  const type = (id: string, text: string) => page.locator(`#${id}`).fill(text);
  const saved = () => page.waitForFunction(() => location.pathname === "/brands", { timeout: 20_000 });
  const brands = async () => (JSON.parse(await readFile(path.join(app.dataDir, "brands.json"), "utf-8")) as { brands: Brand[] }).brands;
  const create = async (body: unknown) => (await (await fetch(`${app.url}/api/brands`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json()) as Brand;
  const settings = ({ name, colors, fonts, styleKeywords, narration, playbook }: Brand) => ({ name, colors, fonts, styleKeywords, narration, playbook: { ...playbook, lessons: playbook?.lessons?.map(({ text, example }) => ({ text, example })) } });
  const upload = async (name: string, content: unknown) => {
    const at = path.join(files, `import-${name}.json`);
    await writeFile(at, typeof content === "string" ? content : JSON.stringify(content));
    await (await page.$('input[type="file"][accept*="json"]'))!.uploadFile(at);
  };
  const download = async (name: string): Promise<Record<string, unknown>> => {
    await rm(path.join(files, name), { force: true });
    await press("Download Brand JSON");
    for (let i = 0; i < 100 && !(await readdir(files)).includes(name); i++) await new Promise((r) => setTimeout(r, 100));
    return JSON.parse(await readFile(path.join(files, name), "utf-8")) as Record<string, unknown>;
  };
  const shot = async (name: string) => {
    if (!SHOTS) return;
    await mkdir(SHOTS, { recursive: true });
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) as `${string}.png` });
  };

  beforeAll(async () => {
    files = await mkdtemp(path.join(tmpdir(), "brand-file-e2e-"));
    app = await startBuiltApp({ claudeStub: true });
    browser = await puppeteer.launch({ executablePath: appBrowser()!, headless: true, args: ["--no-sandbox"] });
    page = await browser.newPage();
    await page.setViewport({ width: 1440, height: 1000 });
    await (await browser.target().createCDPSession()).send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: files });
    page.on("pageerror", (e) => problems.push(String(e)));
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await app?.stop();
    if (files) await rm(files, { recursive: true, force: true });
  });

  it("moves a whole brand into a new one, storing it only when it is created", { timeout: 120_000 }, async () => {
    const source = await create(FULL);
    await open(`/brands/${source.id}`);
    // What is typed and not saved is in the file.
    await type("playbook-tone", "Drier still.");
    const file = await download("second-look-brand.json");
    expect(file).toMatchObject({ formatVersion: 1, playbook: { tone: "Drier still.", lessons: [{ text: FULL.lessons[0].text }, FULL.lessons[1]] }, narration: { pronunciations: { Nguyen: "win" }, direction: { pitchShift: -2 } } });
    expect(JSON.stringify(file)).not.toContain(source.id);

    await open("/brands/new");
    expect(await download("new-brand.json")).toMatchObject({ formatVersion: 1, name: "", playbook: { hooks: "" } });
    const before = (await brands()).length;
    // A colour half typed goes with the form the file replaces.
    await type("hex-accent", "#12");
    await shows("Fix what is marked in the form to download it.");
    await upload("copy", { ...file, name: "Third Look", logoPath: "/uploads/not-here.png" });
    await shows("The form is filled in from the file. Check it, then choose Create brand.");
    await shows("Its logo is not on this computer");
    await shows("pronunciations: Nguyen as “win”; a pitch shift of -2");
    await shows("End on an image.");
    expect([await value("bname"), await value("hex-accent"), await value("voice-voiceId"), await value("playbook-tone"), await value("font-heading")]).toEqual(["Third Look", "#303030", "voice-june", "Drier still.", "Space Grotesk"]);
    expect([await value("playbook-graphics-energy"), await value("playbook-graphics-pace"), await value("playbook-graphics-size")]).toEqual(["calm", "as-designed", "smaller"]);
    await shot("brand-file-imported");
    expect(await brands()).toHaveLength(before);

    // The form can still be changed before it is saved, a lesson included.
    await type("playbook-humor", "Once a minute.");
    await press("Remove the lesson: End on an image.");
    await press("Create brand");
    await saved();
    const made = (await brands()).find((b) => b.name === "Third Look")!;
    expect(made.id).not.toBe(source.id);
    expect(settings(made)).toEqual({ ...settings(source), name: "Third Look", playbook: { ...FULL.playbook, tone: "Drier still.", humor: "Once a minute.", lessons: [{ text: FULL.lessons[0].text }] } });
    expect(made.logoPath).toBeNull();
    expect((await brands()).find((b) => b.id === source.id)).toEqual(source);
  });

  it("replaces a brand, names what goes, and leaves the form alone when a file is wrong", { timeout: 120_000 }, async () => {
    const source = await create({ ...FULL, name: "Whole" });
    const target = await create({ name: "Old", styleKeywords: ["loud"], narration: { engine: "local", voiceId: "af_heart", pronunciations: { Leith: "leeth" } }, playbook: { avoid: "Puns." }, lessons: [{ text: "An old lesson." }] });
    await open(`/brands/${source.id}`);
    const file = await download("whole-brand.json");

    await open(`/brands/${target.id}`);
    await type("playbook-avoid", "Puns, and lists.");
    await upload("wrong", { ...file, colors: { accent: "red" }, colours: {} });
    await shows("The file wasn't imported, and the form is as it was.");
    await shows('"colours" is not a brand setting');
    expect([await value("bname"), await value("playbook-avoid"), await value("voice-voiceId")]).toEqual(["Old", "Puns, and lists.", "af_heart"]);
    await shot("brand-file-refused");
    await upload("broken", "{");
    await shows("It is not valid JSON");

    await upload("whole", file);
    await shows("Saving clears them or puts their defaults back: narration.pronunciations.Leith, playbook.avoid.");
    expect((await brands()).find((b) => b.id === target.id)).toEqual(target);
    await press("Save brand");
    await saved();
    const replaced = (await brands()).find((b) => b.id === target.id)!;
    expect(settings(replaced)).toEqual(settings(source));
    expect([replaced.id, replaced.createdAt]).toEqual([target.id, target.createdAt]);

    // A file with nothing but a name clears the rest, the voice, playbook and lessons included.
    await open(`/brands/${target.id}`);
    await upload("bare", { formatVersion: 1, name: "Bare" });
    await shows("narration, playbook");
    await press("Save brand");
    await saved();
    const bare = (await brands()).find((b) => b.id === target.id)!;
    expect(bare).toMatchObject({ name: "Bare", styleKeywords: [] });
    expect(bare).not.toHaveProperty("narration");
    expect(bare).not.toHaveProperty("playbook");

    for (const width of [768, 390, 320]) {
      await page.setViewport({ width, height: 900 });
      await open(`/brands/${target.id}`);
      await upload("narrow", { formatVersion: 1, [`a${"b".repeat(80)}`]: 1 });
      await shows("The file wasn't imported");
      expect(await page.evaluate(() => document.documentElement.scrollWidth), `${width}px`).toBeLessThanOrEqual(width);
      await shot(`brand-file-${width}`);
    }
    expect(problems).toEqual([]);
  });
});
