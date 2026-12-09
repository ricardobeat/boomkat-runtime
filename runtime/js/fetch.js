(function (bk) {
const enc = new TextEncoder();
const dec = new TextDecoder();
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const MAX_REDIRECTS = 20;

const concat = (a, b) => {
    if (a.length === 0) return b;
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
};

function indexOf(buf, needle, from = 0) {
    outer: for (let i = from; i <= buf.length - needle.length; i++) {
        for (let j = 0; j < needle.length; j++) if (buf[i + j] !== needle[j]) continue outer;
        return i;
    }
    return -1;
}

const CRLFCRLF = enc.encode("\r\n\r\n");
const CRLF = enc.encode("\r\n");
// A server sets how much a response makes the client hold: the head, a chunk
// size line and the trailers are capped, and a chunk is passed on as it arrives.
const MAX_HEAD = 64 * 1024;
const MAX_LINE = 4 * 1024;
// Bodies read the socket only while a consumer waits, which is also when the
// unref'd connection keeps the process alive.
const PULL_ON_DEMAND = { highWaterMark: 0 };

class Reader {
    constructor(conn) {
        this.conn = conn;
        this.buf = new Uint8Array(0);
        this.eof = false;
    }
    async fill() {
        const chunk = await this.conn.read();
        if (chunk === null) {
            this.eof = true;
            return false;
        }
        this.buf = concat(this.buf, chunk);
        return true;
    }
    async until(needle, max) {
        let from = 0;
        for (;;) {
            const i = indexOf(this.buf, needle, from);
            if (i >= 0) {
                if (i > max) break;
                const head = this.buf.subarray(0, i);
                this.buf = this.buf.subarray(i + needle.length);
                return head;
            }
            // No match can start within max bytes any more.
            if (this.buf.length >= max + needle.length) break;
            from = Math.max(0, this.buf.length - needle.length + 1);
            if (!(await this.fill())) throw new TypeError("connection closed before the response was complete");
        }
        throw new TypeError(`response line or head over ${max} bytes`);
    }
    async next() {
        if (this.buf.length > 0) {
            const out = this.buf;
            this.buf = new Uint8Array(0);
            return out;
        }
        return this.conn.read();
    }
    // Up to n bytes, as soon as any are there.
    async some(n) {
        const chunk = await this.next();
        if (chunk === null) throw new TypeError("connection closed mid-body");
        if (chunk.length > n) this.buf = chunk.subarray(n);
        return chunk.length > n ? chunk.subarray(0, n) : chunk;
    }
}

// Aborting while the body is read closes the connection and errors the body
// with the signal's reason, as the fetch standard does.
function abortOnSignal(stream, signal, conn) {
    const source = stream.getReader();
    let onAbort;
    const stop = () => signal.removeEventListener("abort", onAbort);
    return new ReadableStream({
        start(c) {
            onAbort = () => { conn.close(); c.error(signal.reason); source.cancel(signal.reason).catch(() => {}); };
            if (signal.aborted) onAbort();
            else signal.addEventListener("abort", onAbort, { once: true });
        },
        async pull(c) {
            let r;
            try { r = await source.read(); } catch (e) { stop(); throw signal.aborted ? signal.reason : e; }
            if (r.done) { stop(); c.close(); } else c.enqueue(r.value);
        },
        cancel(reason) { stop(); return source.cancel(reason); },
    }, PULL_ON_DEMAND);
}

function bodyStream(reader, headers, method, status) {
    const conn = reader.conn;
    const done = (c) => { c.close(); conn.close(); };
    if (method === "HEAD" || status === 204 || status === 304 || (status >= 100 && status < 200)) {
        conn.close();
        return null;
    }
    const te = (headers.get("transfer-encoding") || "").toLowerCase();
    if (te.includes("chunked")) {
        let left = 0;
        return new ReadableStream({
            async pull(c) {
                if (left === 0) {
                    const line = dec.decode(await reader.until(CRLF, MAX_LINE));
                    const m = /^([0-9a-fA-F]{1,13})[ \t]*(;.*)?$/.exec(line);
                    if (!m) throw new TypeError("bad chunk size");
                    left = parseInt(m[1], 16);
                    if (left === 0) {
                        let trailers = 0;
                        for (;;) {
                            const t = await reader.until(CRLF, MAX_LINE);
                            if (t.length === 0) break;
                            if ((trailers += t.length) > MAX_HEAD) throw new TypeError("trailers too large");
                        }
                        return done(c);
                    }
                }
                const part = await reader.some(left);
                left -= part.length;
                c.enqueue(part.slice());
                if (left === 0 && (await reader.until(CRLF, 0)).length !== 0) throw new TypeError("bad chunk end");
            },
            cancel: () => conn.close(),
        }, PULL_ON_DEMAND);
    }
    const length = headers.get("content-length");
    if (length !== null) {
        if (!/^\d{1,15}$/.test(length.trim())) throw new TypeError("bad content-length");
        let left = Number(length);
        return new ReadableStream({
            async pull(c) {
                if (left === 0) return done(c);
                const chunk = await reader.next();
                if (chunk === null) throw new TypeError("connection closed mid-body");
                const part = chunk.length > left ? chunk.subarray(0, left) : chunk;
                left -= part.length;
                c.enqueue(part.slice());
                if (left === 0) done(c);
            },
            cancel: () => conn.close(),
        }, PULL_ON_DEMAND);
    }
    return new ReadableStream({
        async pull(c) {
            const chunk = await reader.next();
            if (chunk === null) return done(c);
            c.enqueue(chunk.slice());
        },
        cancel: () => conn.close(),
    }, PULL_ON_DEMAND);
}

const FRAMING = ["content-length", "transfer-encoding", "connection", "keep-alive", "te", "trailer", "upgrade"];

// The operation's result, or the signal's reason as soon as it aborts. On
// abort the operation is cancelled; a result that still arrives goes to
// `discard`.
function abortable(promise, signal, discard, cancel) {
    if (!signal) return promise;
    if (signal.aborted) {
        promise.then(discard, () => {});
        cancel();
        return Promise.reject(signal.reason);
    }
    return new Promise((resolve, reject) => {
        let aborted = false;
        const onAbort = () => { aborted = true; reject(signal.reason); cancel(); };
        signal.addEventListener("abort", onAbort, { once: true });
        promise.then(
            (value) => { signal.removeEventListener("abort", onAbort); if (aborted) discard(value); else resolve(value); },
            (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
        );
    });
}

async function requestOnce(url, method, headers, body, signal) {
    const tls = url.protocol === "https:";
    if (!tls && url.protocol !== "http:") throw new TypeError("unsupported protocol: " + url.protocol);
    const port = Number(url.port) || (tls ? 443 : 80);
    const connecting = bk.op(bk.connect, url.hostname.replace(/^\[|\]$/g, ""), port, tls);
    const op = bk.lastOp();
    const rid = await abortable(connecting, signal, (late) => new bk.Handle(late).close(), () => bk.cancelConnect(op));
    const conn = new bk.Handle(rid);
    const abort = () => conn.close();
    signal?.addEventListener("abort", abort, { once: true });
    try {
        const h = new Headers(headers);
        // bkr frames the request and closes the connection itself; headers
        // that say otherwise would let a proxy read the body as another request.
        for (const name of FRAMING) h.delete(name);
        if (!h.has("host")) h.set("host", url.host);
        if (!h.has("user-agent")) h.set("user-agent", "bkr");
        if (!h.has("accept")) h.set("accept", "*/*");
        if (!h.has("accept-encoding")) h.set("accept-encoding", "gzip, deflate");
        h.set("connection", "close");
        if (body !== null) h.set("content-length", String(body.length));
        else if (method === "POST" || method === "PUT" || method === "PATCH") h.set("content-length", "0");
        let head = `${method} ${url.pathname}${url.search} HTTP/1.1\r\n`;
        for (const [k, v] of h) head += `${k}: ${v}\r\n`;
        await conn.write(enc.encode(head + "\r\n"));
        if (body !== null && body.length) await conn.write(body);
        const reader = new Reader(conn);
        const text = dec.decode(await reader.until(CRLFCRLF, MAX_HEAD));
        const lines = text.split("\r\n");
        const m = /^HTTP\/1\.[01] (\d{3}) ?(.*)$/.exec(lines[0]);
        if (!m) throw new TypeError("invalid HTTP response");
        const rh = new Headers();
        for (let i = 1; i < lines.length; i++) {
            const c = lines[i].indexOf(":");
            // A line Headers would refuse (a bad name, a stray LF) is dropped.
            if (c > 0) try { rh.append(lines[i].slice(0, c).trim(), lines[i].slice(c + 1).trim()); } catch {}
        }
        const status = Number(m[1]);
        // An unread body must not keep the process alive.
        bk.unref(rid);
        return { status, statusText: m[2].replace(/[^\t\x20-\x7e\x80-\xff]/g, ""), headers: rh, reader, conn };
    } catch (e) {
        conn.close();
        if (signal?.aborted) throw signal.reason;
        throw e;
    } finally {
        signal?.removeEventListener("abort", abort);
    }
}

async function fetch(input, init = {}) {
    const req = input instanceof Request ? input : null;
    let url = new URL(req ? req.url : String(input));
    let method = String(init.method ?? req?.method ?? "GET");
    // A method is a token: anything else could end the request line.
    if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(method)) throw new TypeError(`Invalid method: ${JSON.stringify(method)}`);
    if (/^(CONNECT|TRACE|TRACK)$/i.test(method)) throw new TypeError(`Forbidden method: ${method}`);
    // The standard methods are case-insensitive; any other is sent as given.
    if (/^(DELETE|GET|HEAD|OPTIONS|POST|PUT|PATCH)$/i.test(method)) method = method.toUpperCase();
    const headers = new Headers(init.headers ?? req?.headers);
    const signal = init.signal ?? req?.signal ?? null;
    let body = null;
    const rawBody = init.body ?? (req && req.body ? await req.bytes() : null);
    if (rawBody !== null && rawBody !== undefined) {
        const r = new Request(url, { method: "POST", body: rawBody });
        if (!headers.has("content-type") && r.headers.has("content-type")) headers.set("content-type", r.headers.get("content-type"));
        body = await r.bytes();
    }
    const redirect = init.redirect ?? "follow";
    signal?.throwIfAborted();
    for (let hops = 0; ; hops++) {
        const res = await requestOnce(url, method, headers, body, signal);
        if (REDIRECTS.has(res.status) && res.headers.has("location") && redirect !== "manual") {
            res.conn.close();
            if (redirect === "error") throw new TypeError("redirect not allowed");
            if (hops >= MAX_REDIRECTS) throw new TypeError("too many redirects");
            const next = new URL(res.headers.get("location"), url);
            if (next.origin !== url.origin) {
                headers.delete("authorization");
                headers.delete("proxy-authorization");
                headers.delete("cookie");
            }
            if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
                method = method === "HEAD" ? "HEAD" : "GET";
                body = null;
                headers.delete("content-type");
            }
            url = next;
            continue;
        }
        let stream = bodyStream(res.reader, res.headers, method, res.status);
        if (stream && signal) stream = abortOnSignal(stream, signal, res.conn);
        const coding = CONTENT_CODINGS[(res.headers.get("content-encoding") || "").trim().toLowerCase()];
        if (stream && coding) stream = decoded(stream, coding);
        const out = new Response(stream, { status: res.status === 101 ? 200 : res.status, statusText: res.statusText, headers: res.headers });
        Object.defineProperty(out, "url", { value: url.href });
        Object.defineProperty(out, "redirected", { value: hops > 0 });
        return out;
    }
}

// ---- compression ----

const FORMATS = { "gzip": 0, "deflate": 1, "deflate-raw": 2 };

function codec(format, compress) {
    const f = FORMATS[format];
    if (f === undefined) throw new TypeError(`unsupported compression format: ${format}`);
    return bk.zlibNew(f, compress);
}

// A codec as a writable side and a readable side. Output is made only as the
// readable side is read: each write waits until its input has gone through,
// and the codec gives at most 1 MiB per push, so a small compressed input
// cannot fill memory faster than a consumer takes it.
function codecStream(format, compress) {
    const id = codec(format, compress);
    const EMPTY = new Uint8Array(0);
    let ended = false;
    const end = () => { if (!ended) { ended = true; bk.zlibEnd(id); } };
    let input = null;      // { bytes, finish, done, fail } waiting for the reader
    let wake = null;       // a pull waiting for input
    const offer = (bytes, finish) => new Promise((done, fail) => {
        input = { bytes, finish, done, fail };
        if (wake) { wake(); wake = null; }
    });
    const readable = new ReadableStream({
        async pull(c) {
            try {
                for (;;) {
                    if (ended) return;
                    let out;
                    if (bk.zlibMore(id)) {
                        out = bk.zlibPush(id, EMPTY, false);
                    } else if (input) {
                        const job = input;
                        out = bk.zlibPush(id, job.bytes, job.finish);
                        // The codec holds what it has not read: once its output
                        // is drained, the rest of this job is no input.
                        if (bk.zlibMore(id)) job.bytes = EMPTY;
                        else {
                            input = null;
                            job.done();
                            if (job.finish) {
                                if (out.length) c.enqueue(out);
                                end();
                                c.close();
                                return;
                            }
                        }
                    } else {
                        await new Promise((r) => { wake = r; });
                        continue;
                    }
                    if (out.length) { c.enqueue(out); return; }
                }
            } catch (e) {
                end();
                if (input) { input.fail(e); input = null; }
                throw e;
            }
        },
        cancel(reason) {
            end();
            if (input) { input.fail(reason); input = null; }
        },
    }, { highWaterMark: 0 });
    const writable = new WritableStream({
        write: (chunk) => offer(bk.asBytes(chunk), false),
        close: () => offer(EMPTY, true),
        abort(reason) {
            end();
            if (input) { input.fail(reason); input = null; }
        },
    });
    return { readable, writable };
}

class CompressionStream {
    constructor(format) { const t = codecStream(String(format), true); this.readable = t.readable; this.writable = t.writable; }
}

class DecompressionStream {
    constructor(format) { const t = codecStream(String(format), false); this.readable = t.readable; this.writable = t.writable; }
}

// A decoded view of a fetch body that, like the body, reads only while a
// consumer waits.
function decoded(source, format) {
    const id = codec(format, false);
    const reader = source.getReader();
    let last = false;
    return new ReadableStream({
        async pull(c) {
            try {
                for (;;) {
                    // Output still pending from the last chunk comes first.
                    let out, finished = false;
                    if (bk.zlibMore(id)) {
                        out = bk.zlibPush(id, new Uint8Array(0), false);
                        finished = last && !bk.zlibMore(id);
                    } else {
                        const { done, value } = await reader.read();
                        last = done;
                        out = bk.zlibPush(id, done ? new Uint8Array(0) : value, done);
                        finished = done && !bk.zlibMore(id);
                    }
                    if (out.length) c.enqueue(out);
                    if (finished) { bk.zlibEnd(id); c.close(); return; }
                    if (out.length) return;
                }
            } catch (e) {
                bk.zlibEnd(id);
                reader.cancel(e).catch(() => {});
                throw e;
            }
        },
        cancel(r) { bk.zlibEnd(id); return reader.cancel(r); },
    }, PULL_ON_DEMAND);
}

const CONTENT_CODINGS = { "gzip": "gzip", "x-gzip": "gzip", "deflate": "deflate" };

for (const [name, value] of Object.entries({ CompressionStream, DecompressionStream }))
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
globalThis.fetch = fetch;
})(__bk);
