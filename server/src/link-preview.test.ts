import { describe, expect, it } from "vitest";
import {
  handle,
  isPreviewPng,
  parseConfig,
  sha256Hex,
  PREVIEW_IMAGE_MAX_BYTES,
  PREVIEW_TITLE_MAX,
  type Deps,
} from "./api";
import { CloudflareStore, MemoryStore, type Store } from "./store";
import { MemoryR2, SqliteD1 } from "./test-helpers";
import { AccountStore } from "./account-store";
import { GENERIC_TITLE } from "./preview-page";
import worker, { type Env } from "./worker";

// Opt-in link previews (#514): public title/description stored with a short link and served as
// Open Graph tags at /p/<id>. Only the author's plain text; the key never reaches the server.
const ORIGIN = "https://typebridge.net";
const OWNER_KEY = "owner-key-for-tests-only";
const DAY = 86_400_000;
const START = Date.UTC(2026, 11, 3);
const owner = { Authorization: `Bearer ${OWNER_KEY}` };
const blob = () => {
  const bytes = new Uint8Array(64).fill(7);
  bytes[0] = 1;
  return bytes;
};

async function setup(store: Store) {
  let now = START;
  const deps: Deps = {
    store,
    config: parseConfig({ OWNER_KEY_SHA256: await sha256Hex(OWNER_KEY) }),
    now: () => now,
    randomBytes: (n) => crypto.getRandomValues(new Uint8Array(n)),
  };
  const create = async (query: string, headers: Record<string, string> = owner) => {
    const response = await handle(
      new Request(`https://api.typebridge.net/api/v1/s${query}`, {
        method: "POST",
        body: blob(),
        headers: { Origin: ORIGIN, ...headers },
      }),
      deps,
    );
    return {
      status: response.status,
      body: (await response.json()) as { id: string; deleteToken: string; error?: string },
    };
  };
  // Crawlers send no Origin and no fragment.
  const page = async (id: string) => {
    const response = await handle(new Request(`https://api.typebridge.net/p/${id}`), deps);
    return { response, html: await response.text() };
  };
  const putImage = async (id: string, token: string, png: Uint8Array) =>
    (
      await handle(
        new Request(`https://api.typebridge.net/api/v1/s/${id}/preview-image`, {
          method: "PUT",
          body: png.slice(),
          headers: { Origin: ORIGIN, "X-Delete-Token": token },
        }),
        deps,
      )
    ).status;
  const image = (id: string) => handle(new Request(`https://api.typebridge.net/p/${id}/og.png`), deps);
  const remove = (id: string, token: string) =>
    handle(
      new Request(`https://api.typebridge.net/api/v1/s/${id}`, {
        method: "DELETE",
        headers: { Origin: ORIGIN, "X-Delete-Token": token },
      }),
      deps,
    );
  const removePreview = async (id: string, headers: Record<string, string>, method = "DELETE") => {
    const response = await handle(
      new Request(`https://api.typebridge.net/api/v1/s/${id}/preview`, { method, headers: { Origin: ORIGIN, ...headers } }),
      deps,
    );
    return { status: response.status, body: response.status === 204 ? null : await response.json() };
  };
  const open = (id: string) =>
    handle(new Request(`https://api.typebridge.net/api/v1/s/${id}`, { headers: { Origin: ORIGIN } }), deps);
  return { create, page, putImage, image, remove, removePreview, open, advance: (ms: number) => (now += ms) };
}

/** A PNG header for the given size: signature, IHDR length and type, width, height, then padding. */
function png(width = 1200, height = 630, size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const q = (params: Record<string, string>) => "?" + new URLSearchParams(params).toString();
const metaContent = (html: string, key: string) =>
  html.match(new RegExp(`<meta (?:property|name)="${key}" content="([^"]*)">`))?.[1];

for (const [name, makeStore] of [
  ["memory store", () => new MemoryStore()],
  ["D1 + R2 store", () => new CloudflareStore(new SqliteD1(), new MemoryR2())],
] as const) {
  describe(`link previews (${name})`, () => {
    it("serves the author’s title and description as Open Graph tags, escaped", async () => {
      const { create, page } = await setup(makeStore());
      const made = await create(
        q({
          expires: "7",
          previewTitle: "Bitcoin & taxes <2026>",
          previewDescription: 'How "tax-loss" harvesting works',
        }),
      );
      expect(made.status).toBe(201);
      const { response, html } = await page(made.body.id);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("X-Robots-Tag")).toBe("noindex");
      expect(response.headers.get("Cache-Control")).toBe("public, max-age=300");
      expect(metaContent(html, "og:title")).toBe("Bitcoin &amp; taxes &lt;2026&gt; · TypeBridge");
      expect(metaContent(html, "og:description")).toBe("How &quot;tax-loss&quot; harvesting works");
      expect(metaContent(html, "twitter:card")).toBe("summary_large_image");
      // The link's own card image, served next to the page (#514 step 2).
      expect(metaContent(html, "og:image")).toBe(`https://api.typebridge.net/p/${made.body.id}/og.png`);
      expect(html).toContain(`data-id="${made.body.id}"`);
      expect(html).not.toContain("<2026>");
      // Only the one inline script runs, by hash.
      expect(response.headers.get("Content-Security-Policy")).toMatch(
        /^default-src 'none'; script-src 'sha256-[A-Za-z0-9+/]+=*';/,
      );
    });

    it("cleans the text to one line and drops an empty description", async () => {
      const { create, page } = await setup(makeStore());
      const made = await create(q({ previewTitle: "  Two\nlines​ here ", previewDescription: " " }));
      const { html } = await page(made.body.id);
      expect(metaContent(html, "og:title")).toBe("Two lines here · TypeBridge");
      expect(metaContent(html, "og:description")).toBeUndefined();
    });

    it("gives links without a preview, unknown, expired and malformed ids the generic card", async () => {
      const { create, page, advance } = await setup(makeStore());
      const plain = await create("?expires=1");
      const expiring = await create(q({ expires: "1", previewTitle: "Soon gone" }));
      expect(metaContent((await page(plain.body.id)).html, "og:title")).toBe(GENERIC_TITLE);
      expect(metaContent((await page("ZZZZZZZZZZ")).html, "og:title")).toBe(GENERIC_TITLE);
      const malformed = await page("bad<id>");
      expect(metaContent(malformed.html, "og:title")).toBe(GENERIC_TITLE);
      expect(malformed.html).toContain('data-id=""');
      expect(metaContent((await page(expiring.body.id)).html, "og:title")).toBe("Soon gone · TypeBridge");
      advance(DAY);
      expect(metaContent((await page(expiring.body.id)).html, "og:title")).toBe(GENERIC_TITLE);
    });

    it("refuses preview text on anonymous links and text that is too long", async () => {
      const { create } = await setup(makeStore());
      expect(await create(q({ previewTitle: "Spam" }), {})).toEqual({
        status: 403,
        body: { error: "preview_not_allowed" },
      });
      expect((await create(q({ previewTitle: "x".repeat(PREVIEW_TITLE_MAX + 1) }))).body.error).toBe("bad_preview");
      expect((await create(q({ previewTitle: "ok", previewDescription: "x".repeat(201) }))).body.error).toBe(
        "bad_preview",
      );
      expect((await create(q({ previewDescription: "no title" }))).body.error).toBe("bad_preview");
      // Without preview text, anonymous links work as before.
      expect((await create("?expires=3", {})).status).toBe(201);
    });
  });

  describe(`link preview images (${name})`, () => {
    it("stores the creator's card, serves it to crawlers and deletes it with the link", async () => {
      const store = makeStore();
      const { create, putImage, image, remove } = await setup(store);
      const made = await create(q({ previewTitle: "With a card" }));
      expect(await putImage(made.body.id, "wrong-token", png())).toBe(403);
      expect(await putImage(made.body.id, made.body.deleteToken, png())).toBe(204);
      const served = await image(made.body.id);
      expect(served.status).toBe(200);
      expect(served.headers.get("Content-Type")).toBe("image/png");
      expect(served.headers.get("Content-Security-Policy")).toBe("default-src 'none'; sandbox");
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(png());
      expect((await remove(made.body.id, made.body.deleteToken)).status).toBe(204);
      const gone = await image(made.body.id);
      expect(gone.status).toBe(302);
      expect(gone.headers.get("Location")).toBe("https://typebridge.net/og-image.png");
      expect(await store.getPreviewImage(made.body.id)).toBeNull();
    });

    it("removes the preview and keeps the link", async () => {
      const store = makeStore();
      const { create, page, putImage, image, removePreview, open } = await setup(store);
      const made = await create(q({ previewTitle: "Withdrawn", previewDescription: "A public line" }));
      const { id, deleteToken } = made.body;
      expect(await putImage(id, deleteToken, png())).toBe(204);
      const token = { "X-Delete-Token": deleteToken };
      // A wrong or missing token, and an unknown id, change nothing and look the same.
      const refused = { status: 403, body: { error: "forbidden" } };
      expect(await removePreview(id, { "X-Delete-Token": "wrong-token" })).toEqual(refused);
      expect(await removePreview(id, {})).toEqual(refused);
      expect(await removePreview("ZZZZZZZZZZ", token)).toEqual(refused);
      expect((await removePreview(id, token, "GET")).status).toBe(405);
      expect((await removePreview("bad-id", token)).status).toBe(404);
      expect(metaContent((await page(id)).html, "og:title")).toBe("Withdrawn · TypeBridge");
      expect((await image(id)).status).toBe(200);

      expect(await removePreview(id, token)).toEqual({ status: 204, body: null });
      const { html } = await page(id);
      expect(metaContent(html, "og:title")).toBe(GENERIC_TITLE);
      expect(html).not.toContain("A public line");
      expect(html).toContain(`data-id="${id}"`); // The posted address still leads to the document.
      expect((await image(id)).status).toBe(302);
      expect(await store.getPreviewImage(id)).toBeNull();
      expect((await store.getMeta(id))?.preview).toBeNull();
      const document = await open(id);
      expect(document.status).toBe(200);
      expect(new Uint8Array(await document.arrayBuffer())).toEqual(blob());

      // A retry is safe, no new card can be uploaded, and the token still deletes the link.
      expect((await removePreview(id, token)).status).toBe(204);
      expect(await putImage(id, deleteToken, png())).toBe(409);
      expect(await store.getPreviewImage(id)).toBeNull();
    });

    it("takes the owner key for removing a preview, as for deleting a link", async () => {
      const { create, page, removePreview } = await setup(makeStore());
      const made = await create(q({ previewTitle: "Reported" }));
      expect((await removePreview(made.body.id, owner)).status).toBe(204);
      expect(metaContent((await page(made.body.id)).html, "og:title")).toBe(GENERIC_TITLE);
      // A link that never had a preview gives the same answer.
      const plain = await create("?expires=1");
      expect((await removePreview(plain.body.id, owner)).status).toBe(204);
    });

    it("refuses images for links without a preview, of the wrong size or too large", async () => {
      const { create, putImage, image, advance } = await setup(makeStore());
      const plain = await create("?expires=1");
      expect(await putImage(plain.body.id, plain.body.deleteToken, png())).toBe(409);
      const made = await create(q({ expires: "1", previewTitle: "Card" }));
      expect(await putImage(made.body.id, made.body.deleteToken, png(1200, 600))).toBe(400);
      expect(await putImage(made.body.id, made.body.deleteToken, new TextEncoder().encode("<svg/>"))).toBe(400);
      expect(await putImage(made.body.id, made.body.deleteToken, png(1200, 630, PREVIEW_IMAGE_MAX_BYTES + 1))).toBe(
        413,
      );
      expect(await putImage("ZZZZZZZZZZ", made.body.deleteToken, png())).toBe(403);
      // Without an uploaded image, and once the link expires, crawlers get the generic image.
      expect((await image(made.body.id)).status).toBe(302);
      expect(await putImage(made.body.id, made.body.deleteToken, png())).toBe(204);
      expect((await image(made.body.id)).status).toBe(200);
      advance(DAY);
      expect((await image(made.body.id)).status).toBe(302);
    });
  });
}

// R2 and D1 share no transaction (#514): a deletion can run while a card is being written.
describe("link preview images racing a deletion", () => {
  const HOUR = 3_600_000;

  async function racing() {
    const d1 = new SqliteD1();
    const r2 = new MemoryR2();
    const store = new CloudflareStore(d1, r2);
    const server = await setup(store);
    const made = await server.create(q({ expires: "1", previewTitle: "Card" }));
    const { id, deleteToken } = made.body;
    const upload = (bytes = png()) => server.putImage(id, deleteToken, bytes);
    const remove = async () => expect((await server.remove(id, deleteToken)).status).toBe(204);
    const withdraw = async () => expect((await server.removePreview(id, { "X-Delete-Token": deleteToken })).status).toBe(204);
    /** Runs `during` once, after the next upload was accepted and just before its image reaches R2. */
    const duringNextWrite = (during: () => Promise<unknown>, options: { thenDie?: boolean } = {}) => {
      const write = r2.put.bind(r2);
      r2.put = async (key, value) => {
        r2.put = write;
        await during();
        await write(key, value);
        if (options.thenDie) throw new Error("Worker died");
      };
    };
    const images = () => [...r2.objects.keys()].filter((key) => key.startsWith("p/"));
    const unfinished = () => d1.db.prepare("SELECT object_key FROM account_orphans").all().length;
    return { ...server, r2, d1, store, id, deleteToken, upload, remove, withdraw, duringNextWrite, images, unfinished };
  }

  it("keeps no image when the link is deleted during the upload", async () => {
    const { upload, remove, duringNextWrite, images, unfinished } = await racing();
    duringNextWrite(remove);
    expect(await upload()).toBe(403);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });

  it("keeps no image when only the preview is removed during the upload", async () => {
    const { id, open, upload, withdraw, duringNextWrite, images, unfinished } = await racing();
    duringNextWrite(withdraw);
    expect(await upload()).toBe(403);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
    expect((await open(id)).status).toBe(200);
  });

  it("writes nothing for a preview removed before the image arrived in full", async () => {
    const { store, id, withdraw, images, unfinished } = await racing();
    await withdraw();
    expect(await store.putPreviewImage(id, png(), START)).toBe(false);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });

  it("removes a preview although its image cannot be deleted, and leaves that to the hourly cleanup", async () => {
    const { store, id, r2, page, image, open, upload, withdraw, images, unfinished } = await racing();
    expect(await upload()).toBe(204);
    const realDelete = r2.delete.bind(r2);
    r2.delete = async () => {
      throw new Error("R2 unavailable");
    };
    await withdraw();
    // Nothing shows the preview any more, though its image is still stored.
    expect(metaContent((await page(id)).html, "og:title")).toBe(GENERIC_TITLE);
    expect((await image(id)).status).toBe(302);
    expect(images()).toEqual([`p/${id}.png`]);
    expect(unfinished()).toBe(1);
    r2.delete = realDelete;
    expect(await store.sweepPreviewImages(START + HOUR, HOUR, 10)).toBe(1);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
    expect((await open(id)).status).toBe(200);
  });

  it("deletes the image of an upload that died after the preview was removed", async () => {
    const { store, id, upload, withdraw, duringNextWrite, images } = await racing();
    duringNextWrite(withdraw, { thenDie: true });
    await expect(upload()).rejects.toThrow("Worker died");
    expect(images()).toEqual([`p/${id}.png`]);
    expect(await store.sweepPreviewImages(START + HOUR, HOUR, 10)).toBe(1);
    expect(images()).toEqual([]);
  });

  it("answers like an unknown link when the link is deleted just before its preview is removed", async () => {
    const { store, id, deleteToken, remove, removePreview, unfinished } = await racing();
    const removeFromStore = store.removePreview.bind(store);
    store.removePreview = async (...args) => {
      await remove();
      return removeFromStore(...args);
    };
    expect((await removePreview(id, { "X-Delete-Token": deleteToken })).status).toBe(403);
    expect(unfinished()).toBe(0);
  });

  it("keeps no image when the link expires and is cleaned up during the upload", async () => {
    const { store, upload, duringNextWrite, images, unfinished } = await racing();
    duringNextWrite(async () => expect(await store.deleteExpired(START + DAY, 100)).toBe(1));
    expect(await upload()).toBe(403);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });

  it("keeps no image when a deletion stops half-way, after its R2 delete", async () => {
    const { d1, store, upload, remove, duringNextWrite, images, unfinished } = await racing();
    // The row is still there, claimed for deletion, when the upload lands.
    duringNextWrite(async () => {
      d1.db.exec("CREATE TRIGGER stuck BEFORE DELETE ON blobs BEGIN SELECT RAISE(ABORT, 'D1 unavailable'); END");
      await expect(remove()).rejects.toThrow("D1 unavailable");
    });
    expect(await upload()).toBe(403);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
    d1.db.exec("DROP TRIGGER stuck");
    expect(await store.deleteExpired(START, 100)).toBe(1);
  });

  it("writes nothing for a link deleted before the image arrived in full", async () => {
    const { store, id, remove, images, unfinished } = await racing();
    await remove();
    expect(await store.putPreviewImage(id, png(), START)).toBe(false);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });

  it("keeps no image when a second upload finishes and the link is deleted during the first", async () => {
    const { upload, remove, duringNextWrite, images, unfinished } = await racing();
    duringNextWrite(async () => {
      expect(await upload()).toBe(204);
      expect(unfinished()).toBe(1); // The first upload stays on record while it is still writing.
      await remove();
    });
    expect(await upload()).toBe(403);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });

  it("keeps the image written last when replacements overlap on a live link", async () => {
    const { id, image, upload, duringNextWrite, unfinished } = await racing();
    const held = png(1200, 630, 80);
    duringNextWrite(async () => expect(await upload()).toBe(204));
    expect(await upload(held)).toBe(204);
    expect(new Uint8Array(await (await image(id)).arrayBuffer())).toEqual(held);
    expect(unfinished()).toBe(0);
  });

  it("leaves the image of an upload that died to the hourly cleanup, if its link is gone", async () => {
    const { store, id, r2, upload, remove, duringNextWrite, images, unfinished } = await racing();
    duringNextWrite(remove, { thenDie: true });
    await expect(upload()).rejects.toThrow("Worker died");
    expect(images()).toEqual([`p/${id}.png`]);
    expect(await store.sweepPreviewImages(START + HOUR - 1, HOUR, 10)).toBe(0); // May still be uploading.
    // A failed R2 delete is retried by the next run.
    const realDelete = r2.delete.bind(r2);
    r2.delete = async () => {
      throw new Error("R2 unavailable");
    };
    expect(await store.sweepPreviewImages(START + HOUR, HOUR, 10)).toBe(0);
    expect(unfinished()).toBe(1);
    r2.delete = realDelete;
    expect(await store.sweepPreviewImages(START + HOUR, HOUR, 10)).toBe(1);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });

  it("keeps the image of an upload that died, if its link is live", async () => {
    const { d1, r2, store, id, image, upload, duringNextWrite, unfinished } = await racing();
    duringNextWrite(async () => {}, { thenDie: true });
    await expect(upload()).rejects.toThrow("Worker died");
    // The account cleanup shares the table and must leave these entries alone.
    expect(await new AccountStore(d1, r2, () => "").sweep(START + HOUR, HOUR, 10)).toBe(0);
    expect(unfinished()).toBe(1);
    expect(await store.sweepPreviewImages(START + HOUR, HOUR, 10)).toBe(1);
    expect(unfinished()).toBe(0);
    expect((await image(id)).status).toBe(200);
  });

  it("settles uploads that died from the scheduled cleanup", async () => {
    const { d1, r2, upload, remove, duringNextWrite, images, unfinished } = await racing();
    duringNextWrite(remove, { thenDie: true });
    await expect(upload()).rejects.toThrow("Worker died");
    d1.db.exec("UPDATE account_orphans SET since = 1");
    await worker.scheduled(undefined, { DB: d1, BLOBS: r2 } as Env);
    expect(images()).toEqual([]);
    expect(unfinished()).toBe(0);
  });
});

describe("preview PNG check", () => {
  it("accepts only 1200×630 PNG headers", () => {
    expect(isPreviewPng(png())).toBe(true);
    expect(isPreviewPng(png(630, 1200))).toBe(false);
    expect(isPreviewPng(png().subarray(0, 20))).toBe(false);
  });
});
