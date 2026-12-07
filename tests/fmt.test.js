// bkr fmt: regressions for rewrites that changed meaning.
// Run with: bkr test --no-sandbox -A tests/fmt.test.js
import { test, assertEquals } from "test";
import { execPath, run } from "process";
import { mkdir, remove, writeText, readText } from "file";
import { dirname } from "path";

const here = dirname(import.meta.url);

async function fmt(name, text) {
    const dir = `${here}/.fmt-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await mkdir(dir, { recursive: true });
    try {
        await writeText(`${dir}/${name}`, text);
        await run(execPath, { args: ["fmt", `${dir}/${name}`] });
        return await readText(`${dir}/${name}`);
    } finally {
        await remove(dir, { recursive: true });
    }
}

test("CSS pseudo-classes in at-rule preludes keep their colons", async () => {
    const out = await fmt("a.css", "@supports selector(:focus-visible) {\n\ta { color: red; }\n}\n@scope (.card:hover) {\n\tp { color: blue; }\n}\n@media (min-width:600px) {\n\tp { color: blue; }\n}\n");
    assertEquals(out.split("\n").filter((l) => l.startsWith("@")), [
        "@supports selector(:focus-visible) {", "@scope (.card:hover) {", "@media (min-width: 600px) {",
    ]);
});

test("regexes after blocks and control headers are left alone", async () => {
    const src = "function f() {\n}\n/( a)=b/.test(s)\nif (x) /a[ b]=c/.test(y)\nconst r = (a + b) / 2\n";
    assertEquals(await fmt("a.js", src), src);
});

test("division after an object literal stays division", async () => {
    // As division, the parenthesised operand is respaced; as a regex it would not be.
    const out = await fmt("b.js", "const o = {a: 1}\n/( b)/ 2\nconst p = x ? {} : {}\n/( c)\n");
    assertEquals(out, "const o = { a: 1 }\n/(b)/ 2\nconst p = x ? {} : {}\n/(c)\n");
});

test("blocks before a regex statement", async () => {
    const src = "if (a) {\n}\n/x( y)/.test(s)\nclass A {\n}\n/=( b)/.exec(t)\nconst f = () => {\n}\n/a b/.test(u)\n";
    assertEquals(await fmt("c.js", src), src);
});
