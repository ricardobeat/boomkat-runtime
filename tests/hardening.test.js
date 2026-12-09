// Limits and checks on inputs a script or a peer controls.
// Run with: bkr test --no-sandbox -A tests/hardening.test.js
import { test, assert, assertEquals, assertThrows } from "test";
import { getCookie, serve } from "http";
import { listen } from "net";
import { toFileUrl, fromFileUrl } from "path";
import { Database } from "sqlite";
import { execPath, run } from "process";
import { remove, writeText } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);
const enc = new TextEncoder();

// A one-shot server that answers the first request with `reply`, then holds
// the connection open for `hold` ms.
async function replying(reply, fn, hold = 0) {
    const listener = listen({ hostname: "127.0.0.1", port: 0 });
    const served = (async () => {
        const conn = await listener.accept();
        await conn.read();
        try { await conn.write(typeof reply === "string" ? enc.encode(reply) : reply); } catch {}
        if (hold) await new Promise((r) => setTimeout(r, hold));
        conn.close();
    })();
    try {
        await fn(`http://127.0.0.1:${listener.port}/`);
    } finally {
        listener.close();
        await served.catch(() => {});
    }
}

const rejects = (promise) => promise.then(() => "ok", (e) => e.name);

test("fetch caps what a server can make it hold", async () => {
    await replying(`HTTP/1.1 200 OK\r\nx-big: ${"a".repeat(70 * 1024)}\r\n\r\n`, async (url) => {
        assertEquals(await rejects(fetch(url)), "TypeError");
    });
    await replying("HTTP/1.1 200 OK\r\ncontent-length: lots\r\n\r\nx", async (url) => {
        assertEquals(await rejects(fetch(url)), "TypeError");
    });
    await replying(`HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n${"f".repeat(5000)}\r\n`, async (url) => {
        assertEquals(await rejects(fetch(url).then((r) => r.text())), "TypeError");
    });
    // A chunk is passed on as it arrives, not held until it is complete.
    await replying("HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n4;ext=1\r\nabcd\r\n3\r\nefg\r\n0\r\nx-trailer: 1\r\n\r\n", async (url) => {
        assertEquals(await (await fetch(url)).text(), "abcdefg");
    });
});

test("aborting stops a fetch while its body is read", async () => {
    await replying("HTTP/1.1 200 OK\r\ncontent-length: 100\r\n\r\npart", async (url) => {
        const controller = new AbortController();
        const res = await fetch(url, { signal: controller.signal });
        setTimeout(() => controller.abort(), 50);
        assertEquals(await rejects(res.text()), "AbortError");
    }, 300);
});

test("getCookie returns only cookies that were sent", () => {
    const req = new Request("http://x/", { headers: { cookie: "__proto__=a; b=1" } });
    assertEquals(getCookie(req, "constructor"), undefined);
    assertEquals(getCookie(req, "toString"), undefined);
    assertEquals(getCookie(req, "__proto__"), "a");
    assertEquals(Object.keys(getCookie(req)), ["__proto__", "b"]);
});

test("file URLs round-trip and refuse encoded separators", () => {
    const path = "/tmp/a #b?c%d é";
    assertEquals(fromFileUrl(toFileUrl(path)), path);
    assertThrows(() => fromFileUrl("file:///a%2Fb"), TypeError);
    assertThrows(() => fromFileUrl("file:///a%00"), TypeError);
    assertThrows(() => fromFileUrl("file://elsewhere/x"), TypeError);
});

test("ports outside 0 to 65535 are refused", () => {
    assertThrows(() => listen({ hostname: "127.0.0.1", port: 65536 }), RangeError);
    assertThrows(() => listen({ hostname: "127.0.0.1", port: -1 }), RangeError);
});

test("SQL cannot make the schema writable or reach fts3_tokenizer", () => {
    const db = new Database(":memory:");
    try {
        assertThrows(() => db.exec("PRAGMA writable_schema=ON"));
        assertThrows(() => db.exec("SELECT fts3_tokenizer('simple')"));
        assertEquals(db.query("PRAGMA trusted_schema").get().trusted_schema, 0);
    } finally {
        db.close();
    }
});

test("the time limit covers unhandledrejection listeners", async () => {
    const script = `${here}/.hardening-time-limit-${Date.now()}.js`;
    await writeText(script, `addEventListener("unhandledrejection", () => { for (;;) {} });\nPromise.reject(new Error("x"));\n`);
    try {
        const { code, stderr } = await run(execPath, { args: ["--no-sandbox", "--time-limit=200", script] });
        assertEquals(code, 1);
        assert(new TextDecoder().decode(stderr).includes("time limit"));
    } finally {
        await remove(script);
    }
});

test("an aborted connect does not keep the process alive", async () => {
    const script = `${here}/.hardening-abort-${Date.now()}.js`;
    // 10.255.255.1 is not routed: the connect would hang until the OS gives up.
    await writeText(script, `const c = new AbortController(); setTimeout(() => c.abort(), 50);
console.log(await fetch("http://10.255.255.1/", { signal: c.signal }).then(() => "ok", (e) => e.name));`);
    try {
        const started = Date.now();
        const { code, stdout } = await run(execPath, { args: ["--no-sandbox", "--allow-net", script] });
        assertEquals([code, new TextDecoder().decode(stdout).trim()], [0, "AbortError"]);
        assert(Date.now() - started < 5000, "the process outlived the abort");
    } finally {
        await remove(script);
    }
});

test("decompression gives output only as it is read", async () => {
    const zeros = new Blob([new Uint8Array(32 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream("gzip"));
    const packed = new Uint8Array(await new Response(zeros).arrayBuffer());
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip")).getReader();
    const first = await reader.read();
    assert(first.value.length <= 1024 * 1024, `first chunk was ${first.value.length} bytes`);
    await reader.cancel();
    const data = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 7) % 251);
    const back = new Uint8Array(await new Response(
        new Blob([data]).stream().pipeThrough(new CompressionStream("deflate")).pipeThrough(new DecompressionStream("deflate")),
    ).arrayBuffer());
    assert(back.length === data.length && back.every((v, i) => v === data[i]), "round trip changed the data");
});

test("serve refuses a body past maxRequestBodySize", async () => {
    const server = serve({ hostname: "127.0.0.1", port: 0, maxRequestBodySize: 10, fetch: async (r) => new Response(String((await r.bytes()).length)) });
    try {
        const post = (n) => fetch(`http://127.0.0.1:${server.port}/`, { method: "POST", body: "x".repeat(n) }).then((r) => r.status);
        assertEquals([await post(10), await post(11)], [200, 413]);
    } finally {
        await server.stop(true);
    }
    assertThrows(() => serve({ port: 0, maxRequestBodySize: -1, fetch: () => new Response() }), RangeError);
});
