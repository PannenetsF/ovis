import { afterEach, beforeEach, expect, it, mock, spyOn } from "bun:test";
import { act } from "react";
import { openPage, type Page } from "../lib/page.fixture.ts";
import { Composer, type ComposerProps } from "./Composer.tsx";
import * as settingsModule from "../lib/settings.ts";
import * as commandsModule from "../lib/usePaneCommands.ts";
import * as usageModule from "../lib/usage.ts";
import * as voiceModule from "./VoiceInput.tsx";
import * as facesModule from "../lib/fontFaces.ts";
import { composerDrafts } from "../lib/composerDraft.ts";
import { composerImagesKey, writeComposerImages } from "../lib/composerImages.ts";
import { paneLifetimes } from "../lib/paneLifetime.ts";

const pane = "numbered-image-pane", draftKey = `ovis:composer-draft:${pane}`;
const displayed: (string | undefined)[] = [];
const browserGlobals = ["requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver"] as const;
const saved = new Map<string, PropertyDescriptor | undefined>();
let page: Page;

beforeEach(() => {
  displayed.length = 0;
  page = openPage("https://ovis.test/");
  for (const [key, value] of Object.entries({ languages: ["en"], userAgent: "test", maxTouchPoints: 0 })) {
    Object.defineProperty(page.window.navigator, key, { configurable: true, value });
  }
  for (const key of browserGlobals) saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  Object.defineProperty(globalThis, "requestAnimationFrame", { configurable: true, value: () => 1 });
  Object.defineProperty(globalThis, "cancelAnimationFrame", { configurable: true, value: () => {} });
  Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: page.window.ResizeObserver });
  const data = new Map<string, string>();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
  spyOn(settingsModule, "useSettings").mockImplementation(() => ({ settings: { ...settingsModule.DEFAULT_SETTINGS, showUsage: false, composerPasteSend: false }, resolvedLanguage: "en" }) as ReturnType<typeof settingsModule.useSettings>);
  spyOn(commandsModule, "usePaneCommands").mockReturnValue([]);
  spyOn(usageModule, "useUsage").mockReturnValue({ report: null } as ReturnType<typeof usageModule.useUsage>);
  spyOn(facesModule, "useFacesArrived").mockReturnValue(0);
  spyOn(voiceModule, "useDictation").mockReturnValue({ shown: false, voice: { state: "idle" }, forget() {} } as unknown as ReturnType<typeof voiceModule.useDictation>);
  composerDrafts.set(draftKey, "", "replace");
});

afterEach(async () => {
  await page.close();
  composerDrafts.set(draftKey, "", "replace");
  mock.restore();
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  saved.clear();
});

const box = () => page.one<HTMLTextAreaElement>('textarea[aria-label="Message"]');
const send = () => page.one<HTMLButtonElement>('button[aria-label="Send message"]');

function props(sent: string[], upload: ComposerProps["onUploadImage"]): ComposerProps {
  return { paneId: pane, agent: "claude", agentStatus: "idle", connected: true, autoFocus: false, numberedImages: true,
    onSend: (message, _clearDraft, _sendAnyway, _agentOnly, _now, _hold, displayText) => { sent.push(message); displayed.push(displayText); return true; }, onAbort() {}, onUploadImage: upload };
}

async function attach(files: File[]): Promise<void> {
  const input = page.one<HTMLInputElement>('input[type="file"]');
  Object.defineProperty(input, "files", { configurable: true, value: files });
  await act(async () => { input.dispatchEvent(new page.window.Event("change", { bubbles: true }) as unknown as Event); });
}

const photo = (name = "paste.png") => new File(["not really a png"], name, { type: "image/png" });

it("places [Image #N] before the upload finishes and sends a bare path for Claude's native attachment parser", async () => {
  const sent: string[] = [];
  let finish!: (path: string) => void;
  const upload = () => new Promise<string>((resolve) => { finish = resolve; });
  await page.render(<Composer {...props(sent, upload)} />);
  await attach([photo()]);
  expect(box().value).toBe("[Image #1] ");
  expect(send().disabled).toBe(true);
  expect(sent).toEqual([]);
  await act(async () => { finish("/work/.ovis/paste-1.png"); });
  expect(box().value).toBe("[Image #1] ");
  expect(send().disabled).toBe(false);
  await act(async () => { send().click(); });
  expect(sent).toEqual(["/work/.ovis/paste-1.png"]);
  expect(displayed).toEqual(["[Image #1] "]);
  expect(box().value).toBe("");
});

it("keeps several placeholders in pick order however their uploads finish", async () => {
  const sent: string[] = [];
  const finishes: ((path: string) => void)[] = [];
  const upload = () => new Promise<string>((resolve) => { finishes.push(resolve); });
  composerDrafts.set(draftKey, "compare these", "replace");
  await page.render(<Composer {...props(sent, upload)} />);
  await attach([photo("first.png"), photo("second.png")]);
  expect(box().value).toBe("compare these [Image #1] [Image #2] ");
  await act(async () => { finishes[1]!("/work/.ovis/second.png"); });
  await act(async () => { finishes[0]!("/work/.ovis/first.png"); });
  await act(async () => { send().click(); });
  expect(sent).toEqual(["compare these /work/.ovis/first.png /work/.ovis/second.png"]);
  expect(displayed).toEqual(["compare these [Image #1] [Image #2] "]);
});

it("removes a pending image's placeholder and never inserts its path later", async () => {
  const sent: string[] = [];
  let finish!: (path: string) => void;
  const upload = () => new Promise<string>((resolve) => { finish = resolve; });
  await page.render(<Composer {...props(sent, upload)} />);
  await attach([photo()]);
  await act(async () => { page.one<HTMLButtonElement>('button[aria-label="Remove paste.png"]').click(); });
  expect(box().value).toBe("");
  await act(async () => { finish("/work/.ovis/removed.png"); });
  expect(box().value).toBe("");
  expect(sent).toEqual([]);
});

it("does not send a bare image number after its upload fails", async () => {
  const sent: string[] = [];
  const upload = async (): Promise<string> => { throw new Error("upload failed"); };
  await page.render(<Composer {...props(sent, upload)} />);
  await attach([photo()]);
  expect(box().value).toBe("[Image #1] ");
  expect(send().disabled).toBe(true);
  // the failed row explains itself with its own note; it is not also called an orphan
  expect(page.window.document.body.textContent ?? "").not.toContain("no longer has an attached image");
  await act(async () => { send().click(); });
  expect(sent).toEqual([]);
});

it("leaves the existing @path behavior alone without the opt-in", async () => {
  const sent: string[] = [];
  await page.render(<Composer {...props(sent, async () => "/work/.ovis/original.png")} numberedImages={false} />);
  await attach([photo()]);
  expect(box().value).toBe("@/work/.ovis/original.png ");
  await act(async () => { send().click(); });
  expect(sent).toEqual(["@/work/.ovis/original.png "]);
});

it("keeps non-image files as ordinary mentions even in a numbered-image composer", async () => {
  const sent: string[] = [];
  await page.render(<Composer {...props(sent, async () => "/work/notes.txt")} />);
  await attach([new File(["notes"], "notes.txt", { type: "text/plain" })]);
  expect(box().value).toBe("@/work/notes.txt ");
  await act(async () => { send().click(); });
  expect(sent).toEqual(["@/work/notes.txt "]);
});

it("restores a ready image from storage with the draft and still sends its bare path", async () => {
  const sent: string[] = [];
  composerDrafts.set(draftKey, "[Image #1] ask about this", "replace");
  writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/paste-1.png", name: "paste.png" }]);
  await page.render(<Composer {...props(sent, async () => { throw new Error("a restored image must not upload again"); })} />);
  expect(box().value).toBe("[Image #1] ask about this");
  expect(page.one<HTMLButtonElement>('button[aria-label="Remove paste.png"]')).toBeTruthy();
  expect(send().disabled).toBe(false);
  await act(async () => { send().click(); });
  expect(sent).toEqual(["ask about this /work/.ovis/paste-1.png"]);
  expect(displayed).toEqual(["[Image #1] ask about this"]);
});

it("drops a stored mapping whose marker the draft no longer holds", async () => {
  const sent: string[] = [];
  composerDrafts.set(draftKey, "plain prose only", "replace");
  writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/paste-1.png", name: "paste.png" }]);
  await page.render(<Composer {...props(sent, async () => "/work/.ovis/unused.png")} />);
  expect(box().value).toBe("plain prose only");
  expect(page.window.document.querySelector('button[aria-label="Remove paste.png"]')).toBeNull();
  await act(async () => { send().click(); });
  expect(sent).toEqual(["plain prose only"]);
});

it("blocks the send and explains itself when a marker has no attached image after a reload", async () => {
  const sent: string[] = [];
  composerDrafts.set(draftKey, "[Image #9] where did the upload go", "replace");
  await page.render(<Composer {...props(sent, async () => "/work/.ovis/never.png")} />);
  expect(send().disabled).toBe(true);
  const body = page.window.document.body.textContent ?? "";
  expect(body).toContain("[Image #9]");
  expect(body).toContain("no longer has an attached image");
  await act(async () => { send().click(); });
  expect(sent).toEqual([]);
});

it("removes the persisted mapping once the message is sent", async () => {
  const sent: string[] = [];
  composerDrafts.set(draftKey, "[Image #1] ask about this", "replace");
  writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/paste-1.png", name: "paste.png" }]);
  await page.render(<Composer {...props(sent, async () => { throw new Error("a restored image must not upload again"); })} />);
  expect(paneLifetimes.paneStorage.getItem(composerImagesKey(draftKey))).not.toBeNull();
  await act(async () => { send().click(); });
  expect(paneLifetimes.paneStorage.getItem(composerImagesKey(draftKey))).toBeNull();
});

it.each(["[Image #1]", "[Image #1]\nask about this"])("restores and expands a marker without its original trailing space: %s", async (draft) => {
  const sent: string[] = [];
  composerDrafts.set(draftKey, draft, "replace");
  writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/paste-1.png", name: "paste.png" }]);
  await page.render(<Composer {...props(sent, async () => { throw new Error("must not upload again"); })} />);
  expect(send().disabled).toBe(false);
  await act(async () => { send().click(); });
  expect(sent[0]).not.toContain("[Image #");
  expect(sent[0]).toEndWith("/work/.ovis/paste-1.png");
  expect(displayed).toEqual([draft]);
});

it("removes a restored marker at its tracked position and clears its stored mapping", async () => {
  composerDrafts.set(draftKey, "compare [Image #1] please", "replace");
  writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/paste-1.png", name: "paste.png" }]);
  await page.render(<Composer {...props([], async () => "")} />);
  await act(async () => { page.one<HTMLButtonElement>('button[aria-label="Remove paste.png"]').click(); });
  expect(box().value).toBe("compare please");
  expect(paneLifetimes.paneStorage.getItem(composerImagesKey(draftKey))).toBeNull();
});

it("inserts a numbered marker at the caret before a newline without sending it as prose", async () => {
  const sent: string[] = [];
  composerDrafts.set(draftKey, "before\nafter", "replace");
  await page.render(<Composer {...props(sent, async () => "/work/.ovis/paste-1.png")} />);
  box().setSelectionRange(6, 6);
  await attach([photo()]);
  expect(box().value).toBe("before [Image #1]\nafter");
  expect(send().disabled).toBe(false);
  await act(async () => { send().click(); });
  expect(sent).toEqual(["before \nafter /work/.ovis/paste-1.png"]);
});

it("continues numbering past the images a reload restored", async () => {
  const finishes: ((path: string) => void)[] = [];
  const upload = () => new Promise<string>((resolve) => { finishes.push(resolve); });
  composerDrafts.set(draftKey, "[Image #1] keep going", "replace");
  writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/first.png", name: "first.png" }]);
  await page.render(<Composer {...props([], upload)} />);
  await attach([photo("second.png")]);
  expect(box().value).toBe("[Image #1] keep going [Image #2] ");
  await act(async () => { finishes[0]!("/work/.ovis/second.png"); });
  expect(send().disabled).toBe(false);
});
