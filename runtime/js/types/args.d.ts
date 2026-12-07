declare module "args" {
    export type Type = "string" | "number" | "boolean";
    export interface Option {
        type: Type;
        /** One letter or digit: -p. */
        short?: string;
        default?: unknown;
        required?: boolean;
        /** Collect repeated values in an array. */
        multiple?: boolean;
        choices?: readonly (string | number)[];
        description?: string;
    }
    export type Spec = Record<string, Type | Option>;
    type ValueOf<O> = O extends "string" ? string
        : O extends "number" ? number
        : O extends "boolean" ? boolean
        : O extends { type: infer T; multiple: true } ? ValueOf<T>[]
        : O extends { type: "boolean" } ? boolean
        : O extends { type: infer T; default: any } ? ValueOf<T>
        : O extends { type: infer T; required: true } ? ValueOf<T>
        : O extends { type: infer T } ? ValueOf<T> | undefined
        : never;
    export type Values<S extends Spec> = { [K in keyof S]: ValueOf<S[K]> };
    export class ArgsError extends Error {}
    /** With strict: false, unknown options are kept in positionals instead of throwing. */
    export function parse<const S extends Spec>(
        argv: readonly string[],
        spec: S,
        options?: { strict?: boolean },
    ): { values: Values<S>; positionals: string[] };
    /** A table of the options, for usage messages. */
    export function help(spec: Spec): string;
}
