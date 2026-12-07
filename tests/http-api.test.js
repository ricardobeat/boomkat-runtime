// serve() conveniences: client addresses, middleware, directory route headers
// and cookies. Run with: bkr test --no-sandbox -A tests/http-api.test.js
import { test, assert, assertEquals, assertThrows } from "test";
import { serve } from "http";
import { mkdir, remove, writeText } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);

async function withServer(options, fn) {
    const server = serve({ hostname: "127.0.0.1", port: 0, ...options });
    try {
        await fn(`http://127.0.0.1:${server.port}`, server);
    } finally {
        await server.stop(true);
    }
}

test("requestIP reports the peer of the request", async () => {
    await withServer({
        routes: { "/ip": (req, server) => Response.json(server.requestIP(req)) },
        fetch: (req, server) => Response.json(server.requestIP(req)),
    }, async (base, server) => {
        assertEquals(await (await fetch(base + "/ip")).json(), { address: "127.0.0.1", family: "IPv4" });
        assertEquals(await (await fetch(base + "/fallback")).json(), { address: "127.0.0.1", family: "IPv4" });
        assertEquals(server.requestIP(new Request("http://x/")), null);
        assertEquals(server.requestIP({}), null);
    });
});

test("directory routes add configured headers to every file response", async () => {
    const dir = `${here}/.http-api-dir-${Date.now()}`;
    await mkdir(dir, { recursive: true });
    await writeText(`${dir}/page.html`, "<p>hi</p>");
    await writeText(`${dir}/mod.ts`, "export const n: number = 1;");
    try {
        await withServer({
            routes: {
                "/d/*": {
                    dir, transpile: true,
                    headers: { "cache-control": "max-age=60", "content-type": "text/plain", "x-frame-options": "DENY" },
                },
            },
        }, async (base) => {
            let res = await fetch(base + "/d/page.html");
            await res.text();
            assertEquals(res.headers.get("cache-control"), "max-age=60");
            assertEquals(res.headers.get("x-frame-options"), "DENY");
            assertEquals(res.headers.get("content-type"), "text/html; charset=utf-8"); // the route's own type wins
            const etag = res.headers.get("etag");
            res = await fetch(base + "/d/page.html", { headers: { "if-none-match": etag } });
            assertEquals([res.status, res.headers.get("cache-control")], [304, "max-age=60"]);
            res = await fetch(base + "/d/mod.js");
            const code = await res.text();
            assert(code.includes("export") && !code.includes(": number"), "transpiled module missing: " + code);
            assertEquals([res.headers.get("content-type"), res.headers.get("cache-control")], ["text/javascript; charset=utf-8", "max-age=60"]);
            res = await fetch(base + "/d/mod.js.map");
            await res.text();
            assertEquals(res.headers.get("x-frame-options"), "DENY");
            res = await fetch(base + "/d/missing.txt");
            assertEquals([res.status, res.headers.get("cache-control")], [404, null]);
        });
    } finally {
        await remove(dir, { recursive: true });
    }
    assertThrows(() => serve({ port: 0, routes: { "/x/*": { dir: ".", headers: "nope" } } }), TypeError);
});
