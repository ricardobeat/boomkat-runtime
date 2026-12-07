// serve() conveniences: client addresses, middleware, directory route headers
// and cookies. Run with: bkr test --no-sandbox -A tests/http-api.test.js
import { test, assert, assertEquals, assertThrows } from "test";
import { serve, getCookie, setCookie, deleteCookie, serializeCookie } from "http";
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

test("middleware wraps routes, directories and the fallback in order", async () => {
    const dir = `${here}/.http-api-mw-${Date.now()}`;
    await mkdir(dir, { recursive: true });
    await writeText(`${dir}/a.txt`, "file");
    const seen = [];
    try {
        await withServer({
            middleware: [
                async (req, next) => {
                    seen.push("outer:" + new URL(req.url).pathname);
                    const res = await next();
                    res.headers.set("x-outer", "1");
                    return res;
                },
                (req, next) => req.headers.get("x-block") ? new Response("blocked", { status: 403 }) : next(),
                (req, next, server) => (assert(server && server.port > 0, "middleware got no server"), next()),
            ],
            routes: {
                "/sync": () => new Response("sync"),
                "/param/:id": (req) => new Response(req.params.id),
                "/files/*": { dir },
                "/static": new Response("static"),
            },
            fetch: () => new Response("fallback", { status: 404 }),
        }, async (base) => {
            let res = await fetch(base + "/sync");
            assertEquals([await res.text(), res.headers.get("x-outer")], ["sync", "1"]);
            res = await fetch(base + "/param/42");
            assertEquals([await res.text(), res.headers.get("x-outer")], ["42", "1"]);
            res = await fetch(base + "/files/a.txt");
            assertEquals([await res.text(), res.headers.get("x-outer")], ["file", "1"]);
            res = await fetch(base + "/nowhere");
            assertEquals([res.status, res.headers.get("x-outer")], [404, "1"]);
            res = await fetch(base + "/sync", { headers: { "x-block": "1" } });
            assertEquals([res.status, await res.text(), res.headers.get("x-outer")], [403, "blocked", "1"]);
            // Static Response routes are answered natively, without middleware.
            res = await fetch(base + "/static");
            assertEquals([await res.text(), res.headers.get("x-outer")], ["static", null]);
            assertEquals(seen, ["outer:/sync", "outer:/param/42", "outer:/files/a.txt", "outer:/nowhere", "outer:/sync"]);
        });
    } finally {
        await remove(dir, { recursive: true });
    }
    // A route set to false falls through to fetch, which middleware wraps once.
    let calls = 0;
    await withServer({
        middleware: [(req, next) => (calls++, next())],
        routes: { "/off": false, "/on": () => new Response("on") },
        fetch: () => new Response("fallback"),
    }, async (base) => {
        assertEquals(await (await fetch(base + "/off")).text(), "fallback");
        assertEquals(calls, 1);
        await (await fetch(base + "/on")).text();
        assertEquals(calls, 2);
    });
    assertThrows(() => serve({ port: 0, middleware: [1], fetch: () => new Response("") }), TypeError);
    assertThrows(() => serve({ port: 0, middleware: () => {}, fetch: () => new Response("") }), TypeError);
});

test("directory routes add configured headers to every file response", async () => {
    const dir = `${here}/.http-api-dir-${Date.now()}`;
    await mkdir(dir, { recursive: true });
    await writeText(`${dir}/page.html`, "<p>hi</p>");
    await writeText(`${dir}/mod.ts`, "export const n: number = 1;");
    try {
        await withServer({
            routes: {
                "/c/*": { dir, headers: [["set-cookie", "a=1"], ["set-cookie", "b=2"]] },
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
            res = await fetch(base + "/c/page.html");
            await res.text();
            assertEquals(res.headers.getSetCookie(), ["a=1", "b=2"]);
            res = await fetch(base + "/d/missing.txt");
            assertEquals([res.status, res.headers.get("cache-control")], [404, null]);
        });
    } finally {
        await remove(dir, { recursive: true });
    }
    assertThrows(() => serve({ port: 0, routes: { "/x/*": { dir: ".", headers: "nope" } } }), TypeError);
});

test("cookies round-trip through requests and responses", async () => {
    await withServer({
        routes: {
            "/set": () => {
                const res = new Response("ok");
                setCookie(res, "session", "a b;c", { httpOnly: true, sameSite: "lax", maxAge: 60 });
                setCookie(res.headers, "theme", "dark");
                deleteCookie(res, "old");
                return res;
            },
            "/read": (req) => Response.json({ all: getCookie(req), one: getCookie(req, "session"), none: getCookie(req, "nope") ?? null }),
        },
    }, async (base) => {
        const res = await fetch(base + "/set");
        await res.text();
        const cookies = res.headers.getSetCookie();
        assertEquals(cookies.length, 3);
        assertEquals(cookies[0], "session=a%20b%3Bc; Max-Age=60; Path=/; HttpOnly; SameSite=Lax");
        assertEquals(cookies[1], "theme=dark; Path=/");
        assertEquals(cookies[2], "old=; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Path=/");
        const read = await (await fetch(base + "/read", { headers: { cookie: 'session=a%20b%3Bc; theme="dark"; theme=light; broken=%E0' } })).json();
        assertEquals(read, { all: { session: "a b;c", theme: "dark", broken: "%E0" }, one: "a b;c", none: null });
    });

    assertEquals(getCookie(new Request("http://x/")), {});
    assertEquals(serializeCookie("id", "1", { prefix: "host" }), "__Host-id=1; Path=/; Secure");
    assertEquals(serializeCookie("id", "1", { prefix: "secure", path: "/app", domain: "example.com" }),
        "__Secure-id=1; Domain=example.com; Path=/app; Secure");
    assertEquals(serializeCookie("id", "1", { expires: new Date(Date.UTC(2030, 0, 1)), secure: true, sameSite: "None", partitioned: true }),
        "id=1; Expires=Tue, 01 Jan 2030 00:00:00 GMT; Path=/; Secure; SameSite=None; Partitioned");
    assertThrows(() => serializeCookie("bad name", "x"), TypeError);
    assertThrows(() => serializeCookie("id", "x", { prefix: "host", domain: "example.com" }), TypeError);
    assertThrows(() => serializeCookie("id", "x", { sameSite: "none" }), TypeError);
    assertThrows(() => serializeCookie("id", "x", { sameSite: "sometimes" }), TypeError);
    assertThrows(() => serializeCookie("id", "x", { path: "/a;b" }), TypeError);
});
