// `bkr types [dir]`: writes <dir>/bkr.d.ts (default: the current directory),
// type declarations for every built-in module, for tsc and editors. Each
// module's declarations live in js/types/<module>.d.ts; this bundles them.
module bkr;

import std::io;
import std::io::file;

const String TYPES_HEADER = `// Type declarations for bkr's built-in modules, written by bkr types.
// Use with a tsconfig.json that includes this file and the web types:
//   { "compilerOptions": { "target": "ESNext", "module": "ESNext",
//       "lib": ["ESNext", "DOM", "DOM.Iterable"], "noEmit": true, "strict": true,
//       "allowImportingTsExtensions": true } }
// Request, Response, URL, WebSocket, streams and crypto.subtle are the web
// standard classes, so they come from lib "DOM". Re-run after upgrading bkr.
`;

const String[] MODULE_TYPES = {
    $embed("js/types/args.d.ts"),
    $embed("js/types/crypto.d.ts"),
    $embed("js/types/file.d.ts"),
    $embed("js/types/http.d.ts"),
    $embed("js/types/net.d.ts"),
    $embed("js/types/path.d.ts"),
    $embed("js/types/permissions.d.ts"),
    $embed("js/types/process.d.ts"),
    $embed("js/types/repl.d.ts"),
    $embed("js/types/sqlite.d.ts"),
    $embed("js/types/test.d.ts"),
    $embed("js/types/typescript.d.ts"),
};

fn int types_main(String[] args) {
    if (args.len > 1) {
        io::eprintn("usage: bkr types [dir]");
        return 2;
    }
    String dir = args.len ? args[0] : ".";
    @pool() {
        DString out;
        out.init(tmem);
        out.append(TYPES_HEADER);
        foreach (types : MODULE_TYPES) {
            out.append_char('\n');
            out.append(types);
        }
        String path = dir.ends_with("/") ? string::tformat("%sbkr.d.ts", dir) : string::tformat("%s/bkr.d.ts", dir);
        if (catch file::save(path, out.str_view())) {
            io::eprintfn("error: cannot write %s", path);
            return 1;
        }
        io::printfn("wrote %s", path);
    };
    return 0;
}
