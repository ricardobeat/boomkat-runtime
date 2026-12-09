const bk = __bk;
export const sep = "/";
export const delimiter = ":";

export function normalize(p) {
    if (p === "") return ".";
    const abs = p.startsWith("/");
    const out = [];
    for (const s of p.split("/")) {
        if (s === "" || s === ".") continue;
        if (s === "..") {
            if (out.length && out[out.length - 1] !== "..") out.pop();
            else if (!abs) out.push("..");
        } else out.push(s);
    }
    const r = (abs ? "/" : "") + out.join("/");
    return r === "" ? "." : p.endsWith("/") && r !== "/" ? r + "/" : r;
}

export function join(...parts) {
    const p = parts.filter((x) => x !== "").join("/");
    return p === "" ? "." : normalize(p);
}

export function isAbsolute(p) { return p.startsWith("/"); }

export function resolve(...parts) {
    let r = "";
    for (let i = parts.length - 1; i >= 0 && !r.startsWith("/"); i--) if (parts[i]) r = parts[i] + (r ? "/" + r : "");
    if (!r.startsWith("/")) r = bk.cwd() + (r ? "/" + r : "");
    const n = normalize(r);
    return n.length > 1 && n.endsWith("/") ? n.slice(0, -1) : n;
}

export function relative(from, to) {
    const a = resolve(from).split("/").filter(Boolean);
    const b = resolve(to).split("/").filter(Boolean);
    let i = 0;
    while (i < a.length && i < b.length && a[i] === b[i]) i++;
    return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

export function dirname(p) {
    if (p === "") return ".";
    const t = p.length > 1 ? p.replace(/\/+$/, "") : p;
    const i = t.lastIndexOf("/");
    if (i < 0) return ".";
    return i === 0 ? "/" : t.slice(0, i);
}

export function basename(p, ext) {
    const t = p.length > 1 ? p.replace(/\/+$/, "") : p;
    let b = t.slice(t.lastIndexOf("/") + 1);
    if (ext && b.endsWith(ext) && b !== ext) b = b.slice(0, -ext.length);
    return b;
}

export function extname(p) {
    const b = basename(p);
    const i = b.lastIndexOf(".");
    return i <= 0 ? "" : b.slice(i);
}

export function parse(p) {
    const base = basename(p), ext = extname(p);
    return { root: p.startsWith("/") ? "/" : "", dir: dirname(p), base, ext, name: ext ? base.slice(0, -ext.length) : base };
}

export function format(o) {
    const dir = o.dir || o.root || "";
    const base = o.base || (o.name || "") + (o.ext || "");
    return dir ? (dir.endsWith("/") ? dir + base : dir + "/" + base) : base;
}

// Each segment is escaped whole, so "#" and "?" stay part of the path.
export function toFileUrl(p) {
    return new URL("file://" + resolve(p).split("/").map(encodeURIComponent).join("/"));
}
// An encoded slash or NUL would decode into a different path than the URL
// names, and a host other than localhost names another machine.
export function fromFileUrl(u) {
    u = u instanceof URL ? u : new URL(u);
    if (u.protocol !== "file:") throw new TypeError("not a file URL");
    if (u.hostname !== "" && u.hostname !== "localhost") throw new TypeError("file URL host must be empty or localhost");
    if (/%2f|%00/i.test(u.pathname)) throw new TypeError("file URL path must not encode / or NUL");
    return decodeURIComponent(u.pathname);
}
