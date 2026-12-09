// Untrusted text in headers, status lines, URLs and the Host header cannot
// add lines to an HTTP message or move a request's path.
// Run with: bkr test --no-sandbox -A tests/http-injection.test.js
import { test, assert, assertEquals, assertThrows } from "test";
import { serve } from "http";
import { connect, listen } from "net";
import { mkdir, remove, writeText } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);
const enc = new TextEncoder();
const dec = new TextDecoder();
const evil = "x\r\nset-cookie: admin=1";

test("headers refuse line breaks and names that are not tokens", () => {
    assertThrows(() => new Headers().set("x-a", evil), TypeError);
    assertThrows(() => new Headers().append("x-a", "a\nb"), TypeError);
    assertThrows(() => new Headers().set("x a", "v"), TypeError);
    assertThrows(() => new Headers({ "x-a": evil }), TypeError);
    assertThrows(() => new Headers({ "x\r\ny": "v" }), TypeError);
    assertThrows(() => new Headers([["x-a", "a\0b"]]), TypeError);
    assertThrows(() => new Response("hi", { headers: { "x-a": evil } }), TypeError);
    assertThrows(() => new Response(null, { status: 302, headers: { location: "/\r\nx: y" } }), TypeError);
    assertThrows(() => new Response("hi", { status: 404, statusText: "Nope\r\nx: y" }), TypeError);
    // Surrounding whitespace, CR and LF included, is trimmed, not refused.
    assertEquals(new Headers({ "X-A": " v\r\n" }).get("x-a"), "v");
    assertEquals(new Response("hi", { headers: { "X-Ok": "\tv " } }).headers.get("x-ok"), "v");
});

test("URLs drop tabs and newlines and escape what cannot go on the wire", () => {
    const u = new URL("http://a/p q\r\nX: y?a b\nc#d e");
    assertEquals([u.pathname, u.search, u.hash], ["/p%20qX:%20y", "?a%20bc", "#d%20e"]);
    assertEquals(new URL("http://a/é?é").href, "http://a/%C3%A9?%C3%A9");
    assertThrows(() => new URL("http://a b/"), TypeError);
    assertThrows(() => new URL("http://a:65536/"), TypeError);
    assertEquals(new URL("http://a:0080/").port, "");
    const s = new URL("http://a/");
    s.pathname = "/a\r\nb c";
    s.search = "q=1 2";
    assertEquals(s.href, "http://a/ab%20c?q=1%202");
    assertThrows(() => { s.hostname = "evil\r\nx"; }, TypeError);
});

test("fetch sends a token method, its own framing and an escaped target", async () => {
    await assertRejects(fetch("http://127.0.0.1:9/", { method: "GET / HTTP/1.1\r\nx: y" }));
    await assertRejects(fetch("http://127.0.0.1:9/", { method: "TRACE" }));
    assertThrows(() => new WebSocket("ws://127.0.0.1:9/", ["a\r\nb"]));

    const listener = listen({ hostname: "127.0.0.1", port: 0 });
    const seen = (async () => {
        const conn = await listener.accept();
        let text = "";
        while (!text.includes("\r\n\r\n")) {
            const chunk = await conn.read();
            if (chunk === null) break;
            text += dec.decode(chunk);
        }
        await conn.write(enc.encode("HTTP/1.1 200 OK\x01\r\nbad name: x\r\ncontent-length: 2\r\n\r\nok"));
        conn.close();
        return text;
    })();
    try {
        const res = await fetch(`http://127.0.0.1:${listener.port}/a b?c d`, {
            method: "post",
            body: "hi",
            headers: { "transfer-encoding": "chunked", connection: "keep-alive" },
        });
        assertEquals([res.status, res.statusText, await res.text()], [200, "OK", "ok"]);
        const head = await seen;
        assert(head.startsWith("POST /a%20b?c%20d HTTP/1.1\r\n"), head);
        assert(!/transfer-encoding|keep-alive/i.test(head), head);
        assert(/\r\ncontent-length: 2\r\n/.test(head), head);
    } finally {
        listener.close();
    }
});

test("the server keeps the routed path and hides dotfiles", async () => {
    const dir = `${here}/.http-injection-${Date.now()}`;
    await mkdir(`${dir}/.git`, { recursive: true });
    await mkdir(`${dir}/.well-known`, { recursive: true });
    await writeText(`${dir}/.env`, "KEY=1");
    await writeText(`${dir}/.git/config`, "cfg");
    await writeText(`${dir}/.well-known/x.txt`, "known");
    await writeText(`${dir}/a.txt`, "file");
    const server = serve({
        hostname: "127.0.0.1",
        port: 0,
        routes: {
            "/static/*": { dir },
            "/*": (req) => Response.json([req.url, new URL(req.url).pathname]),
        },
    });
    const raw = async (host) => {
        const conn = await connect({ hostname: "127.0.0.1", port: server.port });
        await conn.write(enc.encode(`GET /real HTTP/1.1\r\nhost: ${host}\r\nconnection: close\r\n\r\n`));
        let text = "";
        for (let c; (c = await conn.read()) !== null;) text += dec.decode(c);
        conn.close();
        return JSON.parse(text.slice(text.indexOf("\r\n\r\n") + 4));
    };
    try {
        assertEquals(await raw("ok.example:8"), ["http://ok.example:8/real", "/real"]);
        assertEquals(await raw("evil.example/admin?x"), ["http://localhost/real", "/real"]);
        assertEquals(await raw("a#b"), ["http://localhost/real", "/real"]);
        const base = `http://127.0.0.1:${server.port}/static`;
        const status = async (p) => (await fetch(base + p)).status;
        assertEquals(
            [await status("/a.txt"), await status("/.env"), await status("/.git/config"), await status("/%2eenv"), await status("/.well-known/x.txt")],
            [200, 404, 404, 404, 200],
        );
    } finally {
        await server.stop(true);
        await remove(dir, { recursive: true });
    }
});

async function assertRejects(promise) {
    let threw = false;
    try { await promise; } catch { threw = true; }
    assert(threw, "expected a rejection");
}
