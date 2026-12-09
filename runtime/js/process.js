const bk = __bk;
const enc = new TextEncoder();

// Each entry ends in a NUL, which no argument or variable can contain.
const entries = (s) => s.split("\0").slice(0, -1);
const rids = (text) => text.split(" ").map(Number);

export const args = entries(bk.args());
export const main = bk.mainPath();
export const execPath = bk.execPath();
export const pid = bk.pid();
export const exit = (code = 0) => bk.exit(code);

export const env = {
    get: (name) => bk.envGet(name),
    set: (name, value) => bk.envSet(name, String(value)),
    delete: (name) => bk.envDelete(name),
    toObject: () => Object.fromEntries(entries(bk.envAll()).map((l) => {
        const i = l.indexOf("=");
        return [l.slice(0, i), l.slice(i + 1)];
    })),
};

export const stdin = new bk.Handle(0);
export const stdout = new bk.Handle(1);
export const stderr = new bk.Handle(2);

class Child {
    #pid;
    constructor(pid, [stdin, stdout, stderr]) {
        this.#pid = pid;
        this.pid = pid;
        this.stdin = stdin < 0 ? null : new bk.Handle(stdin);
        this.stdout = stdout < 0 ? null : new bk.Handle(stdout);
        this.stderr = stderr < 0 ? null : new bk.Handle(stderr);
        this.status = bk.op(bk.wait, pid);
    }
    kill(signal = 15) { return bk.kill(this.#pid, signal); }
}

// Options are read as own properties, so a property added to
// Object.prototype cannot become a child's arguments or directory.
const hasOwn = Object.hasOwn;
const option = (options, name, fallback) =>
    options != null && hasOwn(options, name) && options[name] !== undefined ? options[name] : fallback;

function mode(m) {
    switch (m) {
        case "piped": return "p";
        case "inherit": return "i";
        case "null": return "n";
    }
    throw new TypeError(`invalid stdio mode: ${m}`);
}

export function spawn(command, options = {}) {
    const args = option(options, "args", []), env = option(options, "env", undefined), cwd = option(options, "cwd", "");
    const stdin = option(options, "stdin", "inherit"), stdout = option(options, "stdout", "inherit"), stderr = option(options, "stderr", "inherit");
    const pairs = env ? Object.entries(env).flatMap(([k, v]) => [k, String(v)]) : undefined;
    const text = bk.spawn(String(command), Array.from(args, String), pairs, String(cwd), mode(stdin) + mode(stdout) + mode(stderr));
    const [pid, ...handles] = rids(text);
    return new Child(pid, handles);
}

export async function run(command, options = {}) {
    const child = spawn(command, { ...options, stdout: "piped", stderr: "piped" });
    const drain = async (h) => {
        const parts = [];
        for (let c; (c = await h.read()) !== null;) parts.push(c);
        h.close();
        return new Blob(parts).bytes();
    };
    const [out, err, code] = await Promise.all([drain(child.stdout), drain(child.stderr), child.status]);
    return { code, stdout: out, stderr: err };
}
