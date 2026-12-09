// Permission boundaries. Each check runs a script in its own bkr from an
// empty working directory, since the working directory is granted by default.
import { test, assertEquals } from "test";
import { execPath, run } from "process";
import { mkdir, remove, stat, writeText } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);
const dec = new TextDecoder();
const root = `${here}/.permissions-fixture-${Date.now()}`;
const app = `${root}/app`, secret = `${root}/secret`, empty = `${root}/empty`;

// Runs `source` as app/main.js and returns what it printed.
async function bkr(flags, source) {
    await writeText(`${app}/main.js`, source);
    const { code, stdout, stderr } = await run(execPath, {
        args: ["--no-sandbox", ...flags, `${app}/main.js`],
        cwd: empty,
    });
    assertEquals(code, 0, dec.decode(stdout) + dec.decode(stderr));
    return dec.decode(stdout).trim();
}

// A script that prints what each attempt did: "ok" or the error code.
const attempts = (lines) => `
const t = async (f) => { try { await f(); return "ok"; } catch (e) { return e.code ?? e.name; } };
const out = [];
${lines.map((l) => `out.push(await t(async () => ${l}));`).join("\n")}
console.log(out.join(" "));`;

async function setup() {
    await mkdir(`${app}/lib`, { recursive: true });
    await mkdir(secret, { recursive: true });
    await mkdir(empty, { recursive: true });
    await writeText(`${app}/lib/own.ts`, "export const own = 1;");
    await writeText(`${secret}/data.json`, '{"token":"s3cr3t"}');
    await writeText(`${secret}/.env`, "API_KEY=hunter2");
    await writeText(`${secret}/file.txt`, "secret");
}

test("permissions", async () => {
    await setup();
    try {
        // A boomkat.toml beside the script grants nothing unless -P asks for it.
        await writeText(`${app}/boomkat.toml`, `[permissions]\nread = ["${secret}"]\n`);
        const read = attempts([`(await import("file")).readText(${JSON.stringify(`${secret}/file.txt`)})`]);
        assertEquals(await bkr([], read), "PERMISSION_DENIED");
        assertEquals(await bkr(["-P"], read), "ok");
        await remove(`${app}/boomkat.toml`);

        // Imports outside the entry script's directory need a read grant.
        const imports = attempts([
            `import("./lib/own.ts")`,
            `import(${JSON.stringify(`${secret}/data.json`)}, { with: { type: "json" } })`,
            `import(${JSON.stringify(`${secret}/.env`)})`,
            `import(${JSON.stringify(`${secret}/missing.js`)})`,
        ]);
        assertEquals(await bkr([], imports), "ok PERMISSION_DENIED PERMISSION_DENIED PERMISSION_DENIED");
        assertEquals(await bkr([`--allow-read=${secret}`], imports), "ok ok ReferenceError TypeError");

        // The native table is out of reach.
        assertEquals(await bkr([], `console.log(typeof globalThis.__bk)`), "undefined");

        // A NUL cannot cut a checked name short.
        const nul = attempts([
            `(await import("file")).readText(${JSON.stringify(`${secret}/file.txt`)} + "\\0")`,
            `(await import("process")).env.get("BKR_DENIED\\0")`,
        ]);
        assertEquals(await bkr([`--allow-read=${root}`, `--deny-read=${secret}/file.txt`, "--allow-env", "--deny-env=BKR_DENIED"], nul),
            "PERMISSION_DENIED PERMISSION_DENIED");

        // Child arguments and environment arrive as given; loader variables
        // need an unrestricted run grant.
        const spawn = `
import { run } from "process";
const text = async (cmd, opts) => new TextDecoder().decode((await run(cmd, opts)).stdout);
const t = async (f) => { try { return await f(); } catch (e) { return e.code ?? e.name; } };
console.log(JSON.stringify([
    await t(() => text("/usr/bin/printf", { args: ["[%s]", "a\\n--b"] })),
    await t(async () => (await text("/usr/bin/env", { args: ["-0"], env: { A: "1\\nB=2" } })).split("\\0").filter(Boolean)),
    await t(() => text("/usr/bin/env", { env: { "A=B": "c" } })),
    await t(() => text("/usr/bin/env", { env: { DYLD_INSERT_LIBRARIES: "/x" } })),
    await t(() => text("/usr/bin/env", { env: { LD_PRELOAD: "/x" } })),
]));`;
        assertEquals(await bkr(["--allow-run=/usr/bin/printf,/usr/bin/env"], spawn),
            JSON.stringify(["[a\n--b]", ["A=1\nB=2"], "TypeError", "PERMISSION_DENIED", "PERMISSION_DENIED"]));

        // A grant by name runs that name from the PATH bkr started with, not a
        // program of the same name elsewhere or on a PATH the script set.
        await mkdir(`${root}/bin`);
        await writeText(`${root}/bin/echo`, "#!/bin/sh\necho planted\n");
        await run("/bin/chmod", { args: ["+x", `${root}/bin/echo`] });
        const programs = `
import { run, env } from "process";
const t = async (f) => { try { return new TextDecoder().decode((await f()).stdout).trim(); } catch (e) { return e.code; } };
const out = [await t(() => run(${JSON.stringify(`${root}/bin/echo`)}))];
env.set("PATH", ${JSON.stringify(`${root}/bin`)});
out.push(await t(() => run("echo", { args: ["real"] })), await t(() => run("no-such-program")));
console.log(out.join(" "));`;
        assertEquals(await bkr(["--allow-run=echo", "--allow-env=PATH"], programs), "PERMISSION_DENIED real PERMISSION_DENIED");

        // Options come from own properties, and kill reaches only live children.
        const children = `
import { run, spawn } from "process";
Object.prototype.args = ["polluted"];
const echoed = new TextDecoder().decode((await run("/bin/echo", {})).stdout).trim();
delete Object.prototype.args;
const child = spawn("/bin/echo", { stdout: "null" });
child.pid = process.pid;
const exited = await child.status;
console.log(JSON.stringify([echoed, exited, child.kill(9)]));`;
        assertEquals(await bkr(["--allow-run=/bin/echo"], children.replace("process.pid", "1")), JSON.stringify(["", 0, false]));

        // A file deny holds in any case on a volume that ignores case, also
        // once its directory is cached.
        if (await stat(`${secret}/FILE.TXT`).then(() => true, () => false)) {
            const cased = attempts([
                `(await import("file")).readText(${JSON.stringify(`${secret}/data.json`)})`,
                `(await import("file")).readText(${JSON.stringify(`${secret}/FILE.TXT`)})`,
                `(await import("file")).readText(${JSON.stringify(`${secret}/file.TXT`)})`,
            ]);
            assertEquals(await bkr([`--allow-read=${secret}`, `--deny-read=${secret}/file.txt`], cased), "ok PERMISSION_DENIED PERMISSION_DENIED");
        }

        // Moving a file out needs read access to it, and SQLite is checked
        // where a link really leads.
        await run("/bin/ln", { args: ["-s", secret, `${empty}/link`] });
        const moves = attempts([
            `(await import("file")).rename(${JSON.stringify(`${secret}/file.txt`)}, "moved.txt")`,
            `new (await import("sqlite")).Database("link/x.db")`,
        ]);
        assertEquals(await bkr([`--allow-write=${secret}`], moves), "PERMISSION_DENIED PERMISSION_DENIED");
        await remove(`${empty}/link`);

        // Every name of a denied address is denied. Nothing listens on port 9,
        // so an allowed attempt fails with a connection error instead.
        const hosts = ["127.0.0.1", "localhost", "LOCALHOST", "localhost.", "::ffff:127.0.0.1", "0.0.0.0", "0", "::", "2130706433", "::1"];
        const connect = attempts(hosts.map((h) => `(await import("net")).connect({ hostname: ${JSON.stringify(h)}, port: 9 })`));
        assertEquals(await bkr(["-A", "--deny-net=127.0.0.1,::1,localhost"], connect), hosts.map(() => "PERMISSION_DENIED").join(" "));
    } finally {
        await remove(root, { recursive: true });
    }
});
