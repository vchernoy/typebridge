import { describe, expect, it } from "vitest";
import { handle, parseConfig, sha256Hex, PREVIEW_TITLE_MAX, type Deps } from "./api";
import { CloudflareStore, MemoryStore, type Store } from "./store";
import { MemoryR2, SqliteD1 } from "./test-helpers";
import { GENERIC_TITLE } from "./preview-page";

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
    return { status: response.status, body: (await response.json()) as { id: string; error?: string } };
  };
  // Crawlers send no Origin and no fragment.
  const page = async (id: string) => {
    const response = await handle(new Request(`https://api.typebridge.net/p/${id}`), deps);
    return { response, html: await response.text() };
  };
  return { create, page, advance: (ms: number) => (now += ms) };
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
      expect(metaContent(html, "og:image")).toBe("https://typebridge.net/og-image.png");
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
}
