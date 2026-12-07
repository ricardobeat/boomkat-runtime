declare module "path" {
    export const sep: "/";
    export const delimiter: ":";
    export interface ParsedPath { root: string; dir: string; base: string; ext: string; name: string }
    export function normalize(path: string): string;
    export function join(...parts: string[]): string;
    export function isAbsolute(path: string): boolean;
    export function resolve(...parts: string[]): string;
    export function relative(from: string, to: string): string;
    export function dirname(path: string): string;
    export function basename(path: string, ext?: string): string;
    export function extname(path: string): string;
    export function parse(path: string): ParsedPath;
    export function format(parts: Partial<ParsedPath>): string;
    export function toFileUrl(path: string): URL;
    export function fromFileUrl(url: string | URL): string;
}
