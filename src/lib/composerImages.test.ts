import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { paneLifetimes } from "./paneLifetime.ts";
import { composerImagesKey, readComposerImages, writeComposerImages } from "./composerImages.ts";

const draftKey = "ovis:composer-draft:local:w7:p3";
const imagesKey = composerImagesKey(draftKey);
let data: Map<string, string>;

beforeEach(() => {
  data = new Map();
  spyOn(paneLifetimes.paneStorage, "getItem").mockImplementation((key) => data.get(key) ?? null);
  spyOn(paneLifetimes.paneStorage, "setItem").mockImplementation((key, value) => { data.set(key, value); });
  spyOn(paneLifetimes.paneStorage, "removeItem").mockImplementation((key) => { data.delete(key); });
});

afterEach(() => mock.restore());

describe("composerImagesKey", () => {
  it("stores the mapping beside its draft under the same pane suffix", () => {
    expect(imagesKey).toBe("ovis:composer-images:local:w7:p3");
  });
});

describe("writeComposerImages / readComposerImages", () => {
  it("round-trips ready mappings and keeps their order", () => {
    writeComposerImages(draftKey, [
      { marker: "[Image #1] ", path: "/work/.ovis/first.png", name: "first.png" },
      { marker: "[Image #2] ", path: "/work/.ovis/second.png", name: "second.png" },
    ]);
    expect(readComposerImages(draftKey)).toEqual([
      { marker: "[Image #1] ", path: "/work/.ovis/first.png", name: "first.png" },
      { marker: "[Image #2] ", path: "/work/.ovis/second.png", name: "second.png" },
    ]);
  });

  it("removes the key when no image remains", () => {
    writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "/work/.ovis/a.png", name: "a.png" }]);
    expect(data.has(imagesKey)).toBe(true);
    writeComposerImages(draftKey, []);
    expect(data.has(imagesKey)).toBe(false);
    expect(readComposerImages(draftKey)).toEqual([]);
  });

  it("accepts Windows drive paths", () => {
    writeComposerImages(draftKey, [{ marker: "[Image #1] ", path: "C:\\Users\\test\\.ovis\\paste.png", name: "paste.png" }]);
    expect(readComposerImages(draftKey)).toEqual([
      { marker: "[Image #1] ", path: "C:\\Users\\test\\.ovis\\paste.png", name: "paste.png" },
    ]);
  });

  it("survives corrupt JSON", () => {
    data.set(imagesKey, "{not json");
    expect(readComposerImages(draftKey)).toEqual([]);
    data.set(imagesKey, JSON.stringify(null));
    expect(readComposerImages(draftKey)).toEqual([]);
  });

  it("drops entries that cannot be trusted as our mappings", () => {
    data.set(imagesKey, JSON.stringify([
      { marker: "[Image #1] ", path: "/work/.ovis/good.png", name: "good.png" },
      { marker: "Image #2", path: "/work/.ovis/bad-marker.png", name: "bad-marker.png" },
      { marker: "[Image #3] ", path: "relative/paste.png", name: "relative.png" },
      { marker: "[Image #4] ", path: `/work/.ovis/${String.fromCharCode(1)}ctrl.png`, name: "ctrl.png" },
      { marker: "[Image #5] ", path: "/work/.ovis/no-name.png" },
      "not an object",
      { marker: "[Image #6] ", path: null, name: "null-path.png" },
    ]));
    expect(readComposerImages(draftKey)).toEqual([
      { marker: "[Image #1] ", path: "/work/.ovis/good.png", name: "good.png" },
    ]);
  });
});
