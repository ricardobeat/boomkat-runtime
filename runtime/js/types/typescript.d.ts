declare module "typescript" {
    export interface TranspileOptions {
        /** Decides TS vs TSX parsing by extension; defaults to module.ts. */
        filename?: string;
        /** Parse as a module (default) or a script. */
        module?: boolean;
        jsx?: "automatic" | "classic";
        jsxImportSource?: string;
        jsxFactory?: string;
        jsxFragmentFactory?: string;
    }
    /** Erases types and lowers JSX. Throws SyntaxError "message (line:column)". */
    export function transpile(source: string, options?: TranspileOptions & { sourceMap?: "inline" | false }): string;
    /** `map` is a version 3 source map as JSON text. */
    export function transpileWithMap(source: string, options?: TranspileOptions): { code: string; map: string };
}
