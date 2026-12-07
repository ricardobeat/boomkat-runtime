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
