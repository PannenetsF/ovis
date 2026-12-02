import { paneLifetimes } from "./paneLifetime.ts";

const PREFIX = "ovis:composer-images:";
const DRAFT_PREFIX = "ovis:composer-draft:";
const MARKER = /^\[Image #\d+\] $/u;
/** A saved paste path is absolute: POSIX `/...` or a Windows drive `C:\...` / `C:/...`. */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/])/u;

/** A C0 control byte in a path could smuggle terminal input; a mapping carrying one is not one we saved. */
function hasControlByte(path: string): boolean {
  for (const char of path) if (char.charCodeAt(0) <= 0x1f) return true;
  return false;
}

export type StoredComposerImage = { marker: string; path: string; name: string };

export function composerImagesKey(draftKey: string): string {
  return PREFIX + draftKey.slice(DRAFT_PREFIX.length);
}

/** Ready, still-valid image mappings saved beside the draft that holds their markers. */
export function readComposerImages(key: string): StoredComposerImage[] {
  let value: unknown;
  try { value = JSON.parse(paneLifetimes.paneStorage.getItem(composerImagesKey(key)) ?? "[]"); }
  catch { return []; }
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is StoredComposerImage => typeof item === "object" && item !== null
    && "marker" in item && typeof item.marker === "string" && MARKER.test(item.marker)
    && "path" in item && typeof item.path === "string" && ABSOLUTE_PATH.test(item.path) && !hasControlByte(item.path)
    && "name" in item && typeof item.name === "string");
}

export function writeComposerImages(key: string, images: readonly StoredComposerImage[]): void {
  const storage = paneLifetimes.paneStorage;
  try {
    if (images.length > 0) storage.setItem(composerImagesKey(key), JSON.stringify(images));
    else storage.removeItem(composerImagesKey(key));
  } catch {
    // The draft still sends in this page. A browser that cannot save it must not lose the draft too.
  }
}
