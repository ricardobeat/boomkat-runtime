// runtime/js/types/<module>.d.ts must declare exactly what each built-in
// module exports; bkr types bundles them into one bkr.d.ts.
// Run with: bkr test --no-sandbox -A tests/types.test.js
import { test, assertEquals, assert } from "test";
import { readText, list } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);
const dir = `${here}/../runtime/js/types`;

// repl starts a prompt on import; it exports nothing.
const SKIP = new Set(["repl"]);
const MODULES = ["args", "crypto", "file", "http", "net", "path", "permissions", "process", "repl", "sqlite", "test", "typescript"];

test("every built-in module has a declaration file", async () => {
    const files = (await list(dir)).map((e) => e.name).filter((n) => n.endsWith(".d.ts")).sort();
    assertEquals(files, MODULES.map((m) => m + ".d.ts"));
});

// Value exports of `declare module "name" { ... }`: functions, consts and
// classes at the block's top level (types and interfaces have no value).
for (const name of MODULES) {
    if (SKIP.has(name)) continue;
    test(`"${name}" declarations match its exports`, async () => {
        const text = await readText(`${dir}/${name}.d.ts`);
        assert(text.startsWith(`declare module "${name}" {`), `${name}.d.ts declares module "${name}"`);
        const declared = [...new Set([...text.matchAll(/^    export (?:function|const|class) ([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]))].sort();
        assertEquals(declared, Object.keys(await import(name)).sort(), `${name}.d.ts vs the module`);
    });
}

test("bkr types writes the declarations", async () => {
    const { execPath, run } = await import("process");
    const { remove, mkdir } = await import("file");
    const out = `${here}/.types-${Date.now()}`;
    await mkdir(out, { recursive: true });
    try {
        const { code } = await run(execPath, { args: ["types", out] });
        assertEquals(code, 0);
        const bundle = await readText(`${out}/bkr.d.ts`);
        for (const name of MODULES) assert(bundle.includes(await readText(`${dir}/${name}.d.ts`)), `bundle has ${name}`);
    } finally {
        await remove(out, { recursive: true });
    }
});
