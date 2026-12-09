import { body as fileBody, exists, readText, stat } from "file";
import { transpile, transpileWithMap } from "typescript";

const bk = __bk;
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "TRACE", "CONNECT"]);
const notFound = () => new Response("Not Found", { status: 404 });

const MIME = {
    html: "text/html; charset=utf-8", htm: "text/html; charset=utf-8",
    js: "text/javascript; charset=utf-8", mjs: "text/javascript; charset=utf-8",
    css: "text/css; charset=utf-8", json: "application/json; charset=utf-8",
    map: "application/json; charset=utf-8", xml: "application/xml",
    svg: "image/svg+xml", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg",
    gif: "image/gif", webp: "image/webp", avif: "image/avif", ico: "image/x-icon",
    wasm: "application/wasm", woff: "font/woff", woff2: "font/woff2",
    ttf: "font/ttf", otf: "font/otf", txt: "text/plain; charset=utf-8",
    ts: "text/plain; charset=utf-8", tsx: "text/plain; charset=utf-8",
    jsx: "text/plain; charset=utf-8", mts: "text/plain; charset=utf-8",
    cts: "text/plain; charset=utf-8",
    pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm",
    mp3: "audio/mpeg", wav: "audio/wav",
};

const TRANSPILED = /\.(?:ts|tsx|jsx|mts|cts)$/i;
const JS_EXT = /^(.*)\.(?:mjs|js)$/i;

function mimeType(path) {
    const dot = path.lastIndexOf(".");
    return dot > path.lastIndexOf("/")
        ? MIME[path.slice(dot + 1).toLowerCase()] || "application/octet-stream"
        : "application/octet-stream";
}

// The request path relative to the route prefix, decoded and checked so that a
// percent-encoded ".." or a NUL byte cannot leave the served directory. Null
// for a bad path, undefined for a hidden one: a name starting with a dot
// (.env, .git) is not served, except under .well-known.
function relativePath(pathname, prefix) {
    const base = prefix + "/";
    if (!pathname.startsWith(base)) return null;
    let rel;
    try { rel = decodeURIComponent(pathname.slice(base.length)); } catch { return null; }
    if (rel.startsWith("/") || rel.includes("\\") || rel.includes("\0")) return null;
    const segments = rel.split("/");
    for (const segment of segments) if (segment === "." || segment === "..") return null;
    for (const segment of segments) if (segment.startsWith(".") && segment !== ".well-known") return undefined;
    return rel === "" || rel.endsWith("/") ? rel + "index.html" : rel;
}

// A request for /app/main.js also tries main.tsx, main.ts, main.jsx, main.mts
// and main.cts, so the URL a browser asks for does not have to exist on disk.
function sourceCandidates(rel) {
    if (TRANSPILED.test(rel)) return [rel];
    const match = JS_EXT.exec(rel);
    if (!match) return [rel];
    return [rel, match[1] + ".tsx", match[1] + ".ts", match[1] + ".jsx", match[1] + ".mts", match[1] + ".cts"];
}

async function findFile(dir, rel) {
    for (const candidate of sourceCandidates(rel)) {
        const path = dir.endsWith("/") ? dir + candidate : dir + "/" + candidate;
        if (!(await exists(path))) continue;
        const info = await stat(path);
        if (info.kind === "file") return { path, rel: candidate, info };
    }
    return null;
}

function etagOf(info) {
    return `W/"${info.size}-${info.mtime.getTime()}"`;
}

function isNotModified(req, etag) {
    const match = req.headers.get("if-none-match");
    return match !== null && match.split(",").some((tag) => tag.trim() === etag);
}

// Transpiled sources are kept per path and re-used until the file's mtime or
// size changes, so a request costs one stat instead of a read and a parse.
function sourceLoader(mode) {
    const cache = new Map();
    return async function load(found) {
        const stamp = `${found.info.size}-${found.info.mtime.getTime()}`;
        const cached = cache.get(found.path);
        if (cached !== undefined && cached.stamp === stamp) return cached;
        const source = await readText(found.path);
        let code, map = null;
        if (mode === false) {
            code = transpile(source, { filename: found.rel });
        } else if (mode === "inline") {
            code = transpile(source, { filename: found.rel, sourceMap: "inline" });
        } else {
            const out = transpileWithMap(source, { filename: found.rel });
            code = out.code;
            map = out.map;
        }
        const entry = { stamp, code, map, etag: `W/"${stamp}"` };
        cache.set(found.path, entry);
        return entry;
    };
}

function directoryHandler(dir, prefix, transpileOn, sourceMaps, extra) {
    const mode = transpileOn ? sourceMaps : false;
    const load = sourceLoader(mode);
    // Route-level headers (cache-control, CSP...) go on every file response;
    // content-type and etag are always the route's own.
    const headers = (own) => {
        const out = new Headers(extra);
        for (const [name, value] of Object.entries(own)) out.set(name, value);
        return out;
    };
    const notModified = (etag) => new Response(null, { status: 304, headers: headers({ etag }) });
    return async function directory(req) {
        let pathname;
        try { pathname = new URL(req.url).pathname; } catch { return new Response("Bad Request", { status: 400 }); }
        const rel = relativePath(pathname, prefix);
        if (rel === null) return new Response("Bad Request", { status: 400 });
        if (rel === undefined) return notFound();
        try {
            if (transpileOn && mode !== false && rel.endsWith(".map")) {
                const found = await findFile(dir, rel.slice(0, -4));
                if (found !== null && TRANSPILED.test(found.rel)) {
                    const entry = await load(found);
                    if (entry.map !== null) {
                        if (isNotModified(req, entry.etag)) return notModified(entry.etag);
                        return new Response(entry.map, {
                            headers: headers({ "content-type": "application/json; charset=utf-8", etag: entry.etag }),
                        });
                    }
                }
            }
            const found = await findFile(dir, rel);
            if (found === null) return notFound();
            if (transpileOn && TRANSPILED.test(found.rel)) {
                const entry = await load(found);
                if (isNotModified(req, entry.etag)) return notModified(entry.etag);
                const body = entry.map === null
                    ? entry.code
                    : entry.code + "\n//# sourceMappingURL=" + pathname + ".map";
                return new Response(body, {
                    headers: headers({ "content-type": "text/javascript; charset=utf-8", etag: entry.etag }),
                });
            }
            if (isNotModified(req, etagOf(found.info))) return notModified(etagOf(found.info));
            return new Response(fileBody(found.path), {
                headers: headers({ "content-type": mimeType(found.rel), etag: etagOf(found.info) }),
            });
        } catch (error) {
            if (error && error.code === "PERMISSION_DENIED") return new Response("Forbidden", { status: 403 });
            // The message names paths on this machine (a transpile error
            // quotes the file): it goes to the log, not to the client.
            console.error(`${pathname}:`, error);
            return new Response("Internal Server Error", { status: 500 });
        }
    };
}

// A route value { dir, transpile, sourceMaps, headers } serves a directory. The path
// must end in /*; GET and HEAD are registered, and the bare prefix redirects
// to the trailing-slash form.
function compileDirectory(compiled, path, value, middleware) {
    if (!path.endsWith("/*")) throw new TypeError(`directory route ${path} must end in /*`);
    const prefix = path.slice(0, -2);
    if (prefix.includes(":") || prefix.includes("*"))
        throw new TypeError(`directory route ${path} cannot have parameters or wildcards in its prefix`);
    for (const key of Object.keys(value))
        if (key !== "dir" && key !== "transpile" && key !== "sourceMaps" && key !== "headers")
            throw new TypeError(`unsupported directory route option ${key}`);
    if (typeof value.dir !== "string" || value.dir === "")
        throw new TypeError(`directory route ${path} needs a dir`);
    if (value.transpile !== undefined && typeof value.transpile !== "boolean")
        throw new TypeError(`directory route ${path}: transpile must be a boolean`);
    if (value.sourceMaps !== undefined && !value.transpile)
        throw new TypeError(`directory route ${path}: sourceMaps needs transpile`);
    const sourceMaps = value.sourceMaps === undefined ? "linked" : value.sourceMaps;
    if (sourceMaps !== "linked" && sourceMaps !== "inline" && sourceMaps !== false)
        throw new TypeError(`directory route ${path}: sourceMaps must be "linked", "inline" or false`);
    let extra = [];
    if (value.headers !== undefined) {
        if (!value.headers || typeof value.headers !== "object")
            throw new TypeError(`directory route ${path}: headers must be an object, an array of pairs or Headers`);
        // Pairs, not an object: repeated headers such as set-cookie stay separate.
        const parsed = new Headers(value.headers);
        extra = [...parsed];
    }
    const handler = middleware(directoryHandler(value.dir, prefix, value.transpile === true, sourceMaps, extra));
    for (const method of ["GET", "HEAD"]) compiled.push({ path, method, handler, params: [] });
    if (prefix !== "") {
        const redirect = () => new Response(null, { status: 308, headers: { location: prefix + "/" } });
        for (const method of ["GET", "HEAD"]) compiled.push({ path: prefix, method, handler: redirect, params: [] });
    }
}

// Middleware wraps a handler: each one receives the request, a `next` that runs
// the rest of the chain, and the server. It may return its own Response, or
// await next() and change what it returns. A chain stays synchronous unless a
// middleware or the handler returns a promise.
function composer(list) {
    if (list === undefined) return (handler) => handler;
    if (!Array.isArray(list) || !list.every((fn) => typeof fn === "function"))
        throw new TypeError("middleware must be an array of functions");
    if (!list.length) return (handler) => handler;
    return (handler) => function handle(req, server) {
        const dispatch = (i) => i === list.length ? handler(req, server) : list[i](req, () => dispatch(i + 1), server);
        return dispatch(0);
    };
}

// Validation and response snapshots happen before binding the listener.
function compileRoutes(routes, fallback, middleware) {
    if (routes === undefined) return [];
    if (!routes || typeof routes !== "object" || Array.isArray(routes))
        throw new TypeError("routes must be an object");
    const compiled = [];
    for (const [path, value] of Object.entries(routes)) {
        if (!path.startsWith("/") || /[\0?#]/.test(path))
            throw new TypeError(`invalid route path ${path}`);
        const segments = path.split("/");
        if (segments.length > 100) throw new RangeError("too many route segments");
        const params = [];
        for (let i = 1; i < segments.length; i++) {
            const segment = segments[i];
            if (segment.startsWith(":")) {
                const name = segment.slice(1);
                if (!/^[A-Za-z_$][\w$]*$/.test(name) || params.includes(name))
                    throw new TypeError(`invalid route parameter ${segment}`);
                params.push(name);
            } else if (segment.includes("*") && (segment !== "*" || i !== segments.length - 1)) {
                throw new TypeError("route wildcard must be the final segment");
            }
        }
        function add(method, handler) {
            if (typeof handler === "function") {
                compiled.push({ path, method, handler: middleware(handler), params });
            } else if (handler instanceof Response) {
                if (handler.bodyUsed || handler._body instanceof ReadableStream)
                    throw new TypeError(`static route ${path} needs an unused buffered Response`);
                const body = handler._body;
                if (body !== null && typeof body !== "string" && !(body instanceof ArrayBuffer) && !ArrayBuffer.isView(body))
                    throw new TypeError(`static route ${path} needs a buffered body`);
                compiled.push({ path, method, status: handler.status,
                    text: handler.status === 200 ? "" : handler.statusText,
                    headers: handler._blob(), body: body === null ? "" : body });
            } else {
                throw new TypeError(`route ${path} must be a function or Response`);
            }
        }
        if (value === false) {
            compiled.push({ path, method: "*", handler: fallback, params }); // already wrapped by serve()
        } else if (typeof value === "function" || value instanceof Response) {
            add("*", value);
        } else if (value && typeof value === "object" && !Array.isArray(value) && value.dir !== undefined) {
            compileDirectory(compiled, path, value, middleware);
        } else {
            if (!value || typeof value !== "object" || Array.isArray(value))
                throw new TypeError(`invalid route ${path}`);
            const entries = Object.entries(value);
            if (!entries.length) throw new TypeError(`route ${path} has no method handlers`);
            for (const [method, handler] of entries) {
                if (!methods.has(method)) throw new TypeError(`unsupported route method ${method}`);
                add(method, handler);
            }
            if (value.GET !== undefined && value.HEAD === undefined) add("HEAD", value.GET);
        }
    }
    return compiled;
}

// Accepts a WebSocket upgrade request: returns the server end of the socket
// and the Response the handler returns to complete the upgrade.
export function upgradeWebSocket(req, options) {
    return bk.wsServer(req, options);
}

export function serve(opts, fetch) {
    if (typeof opts === "function") [opts, fetch] = [{}, opts];
    opts = opts || {};
    fetch = fetch || opts.fetch;
    if (fetch === undefined && opts.routes !== undefined) fetch = notFound;
    if (typeof fetch !== "function") throw new TypeError("serve() needs a fetch handler or routes");
    const middleware = composer(opts.middleware);
    fetch = middleware(fetch);
    const routes = compileRoutes(opts.routes, fetch, middleware);
    const statics = [];
    if (opts.static) {
        for (const [path, res] of Object.entries(opts.static)) {
            if (!(res instanceof Response)) throw new TypeError(`static route ${path} must be a Response`);
            const b = res._body;
            if (b instanceof ReadableStream) throw new TypeError(`static route ${path} cannot stream`);
            statics.push([path, res.status, res.status === 200 ? "" : res.statusText, res._blob(), b === null ? "" : b]);
        }
    }
    const hostname = opts.hostname === undefined ? "0.0.0.0" : String(opts.hostname);
    const port = opts.port === undefined ? 8080 : opts.port | 0;
    const tls = opts.tls === undefined || opts.tls === null ? null : opts.tls;
    if (tls && (typeof tls.cert !== "string" || typeof tls.key !== "string")) {
        throw new TypeError("tls needs cert and key file paths");
    }
    const maxBody = opts.maxRequestBodySize === undefined ? 16 * 1024 * 1024 : opts.maxRequestBodySize;
    if (!Number.isSafeInteger(maxBody) || maxBody < 0) throw new RangeError("maxRequestBodySize must be a whole number of bytes");
    const h = { fetch, error: opts.error, server: null };
    const index = bk.addHandler(h);
    const bound = bk.serve(index, hostname, port, tls ? tls.cert : "", tls ? tls.key : "", maxBody);
    try {
        for (const args of statics) bk.staticRoute(index, ...args);
        for (const route of routes) {
            if (route.handler) bk.httpRoute(index, route.method, route.path, route.handler, route.params);
            else bk.httpStaticRoute(index, route.method, route.path, route.status, route.text, route.headers, route.body);
        }
    } catch (error) {
        bk.stop(index, true);
        throw error;
    }
    let closed;
    const finished = new Promise((r) => { closed = r; });
    const server = {
        hostname,
        port: bound,
        url: new URL(`${tls ? "https" : "http"}://${hostname === "0.0.0.0" ? "localhost" : hostname}:${bound}/`),
        finished,
        async [Symbol.asyncDispose]() { await server.stop(); },
        get workers() { return bk.httpPoolCount(index); },
        // The peer address of the connection that sent `req`, or null once it
        // has closed. Behind a proxy this is the proxy: read its forwarding
        // headers only if you trust it.
        requestIP(req) {
            if (!(req instanceof Request) || !req._id) return null;
            let address = bk.reqRemote(req._id);
            if (!address) return null;
            if (address.startsWith("::ffff:") && address.includes(".")) address = address.slice(7);
            return { address, family: address.includes(":") ? "IPv6" : "IPv4" };
        },
        stop(force = false) {
            bk.stop(index, force);
            if (!bk.httpPoolPending(index)) { closed(); return finished; }
            const check = () => {
                if (bk.httpPoolPending(index)) setTimeout(check, 1);
                else closed();
            };
            check();
            return finished;
        },
    };
    h.server = server;
    bk.fetchFor(index, fetch, server);
    try { bk.httpPoolStart(index); }
    catch (error) { server.stop(true); throw error; }
    server.ready = new Promise(resolve => {
        const check = () => {
            if (server.workers >= bk.httpPoolTarget() || bk.httpPoolCount(index) === 0) resolve(server);
            else setTimeout(check, 1);
        };
        check();
    });
    if (bk.httpPoolTarget() > 1) server.ready.then(() => console.log(`HTTP workers ready: ${server.workers}`));
    if (opts.onListen) opts.onListen(server);
    return server;
}

// ---- cookies ----

const COOKIE_NAME = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const SAME_SITE = { strict: "Strict", lax: "Lax", none: "None" };

// getCookie(req) returns every cookie as an object; getCookie(req, name) one
// value or undefined. Values are percent-decoded when they decode cleanly.
export function getCookie(req, name) {
    const header = req.headers.get("cookie");
    // Own properties only: a cookie named __proto__ is kept as one, and asking
    // for one named constructor or toString that was not sent gives undefined.
    const all = {};
    if (header) {
        for (const part of header.split(";")) {
            const eq = part.indexOf("=");
            if (eq < 0) continue;
            const key = part.slice(0, eq).trim();
            if (!key || Object.hasOwn(all, key)) continue; // first one wins, like browsers send most specific first
            let value = part.slice(eq + 1).trim();
            if (value.length > 1 && value[0] === '"' && value.at(-1) === '"') value = value.slice(1, -1);
            try { value = decodeURIComponent(value); } catch {}
            Object.defineProperty(all, key, { value, enumerable: true, writable: true, configurable: true });
        }
    }
    return name === undefined ? all : Object.hasOwn(all, name) ? all[name] : undefined;
}

// The Set-Cookie value for name=value. Options: path (default "/"), domain,
// maxAge (seconds), expires (Date), httpOnly, secure, sameSite ("strict" |
// "lax" | "none"), partitioned, and prefix ("secure" | "host"), which adds the
// __Secure- / __Host- prefix and enforces its rules.
export function serializeCookie(name, value, options = {}) {
    name = String(name);
    if (!COOKIE_NAME.test(name)) throw new TypeError(`invalid cookie name ${name}`);
    const o = { path: "/", ...options };
    if (o.prefix === "secure") { name = "__Secure-" + name; o.secure = true; }
    else if (o.prefix === "host") {
        name = "__Host-" + name;
        if (o.domain !== undefined || o.path !== "/") throw new TypeError("__Host- cookies need path / and no domain");
        o.secure = true;
    } else if (o.prefix !== undefined) throw new TypeError("cookie prefix must be \"secure\" or \"host\"");
    let out = name + "=" + encodeURIComponent(String(value));
    if (o.maxAge !== undefined) {
        if (!Number.isFinite(o.maxAge)) throw new TypeError("cookie maxAge must be a number of seconds");
        out += "; Max-Age=" + Math.floor(o.maxAge);
    }
    if (o.expires !== undefined) {
        if (!(o.expires instanceof Date) || isNaN(o.expires)) throw new TypeError("cookie expires must be a valid Date");
        out += "; Expires=" + o.expires.toUTCString();
    }
    if (o.domain !== undefined) {
        if (/[;\s]/.test(o.domain)) throw new TypeError("invalid cookie domain");
        out += "; Domain=" + o.domain;
    }
    if (o.path) {
        if (/[;\x00-\x1f]/.test(o.path)) throw new TypeError("invalid cookie path");
        out += "; Path=" + o.path;
    }
    if (o.httpOnly) out += "; HttpOnly";
    if (o.secure) out += "; Secure";
    if (o.sameSite !== undefined) {
        const sameSite = SAME_SITE[String(o.sameSite).toLowerCase()];
        if (!sameSite) throw new TypeError("cookie sameSite must be strict, lax or none");
        if (sameSite === "None" && !o.secure) throw new TypeError("sameSite none needs secure");
        out += "; SameSite=" + sameSite;
    }
    if (o.partitioned) {
        if (!o.secure) throw new TypeError("partitioned cookies need secure");
        out += "; Partitioned";
    }
    return out;
}

const cookieHeaders = (target) => target instanceof Response ? target.headers : target;

// Append a Set-Cookie header to a Response or Headers object.
export function setCookie(target, name, value, options) {
    cookieHeaders(target).append("set-cookie", serializeCookie(name, value, options));
    return target;
}

// Expire a cookie. Pass the same path/domain/prefix it was set with.
export function deleteCookie(target, name, options = {}) {
    return setCookie(target, name, "", { ...options, maxAge: 0, expires: new Date(0) });
}
