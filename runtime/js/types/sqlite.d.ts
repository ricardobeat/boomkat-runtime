declare module "sqlite" {
    /** What a parameter can bind; booleans bind as 1 or 0. */
    export type Value = string | number | bigint | boolean | Uint8Array | null;
    export type Bindings = Value[] | Record<string, Value>;
    /** A result row by column name. Pass your own row type to get and all. */
    export type Row = Record<string, string | number | bigint | Uint8Array | null>;
    export class Statement {
        private constructor();
        /** The first row, or undefined when there is none. */
        get<T = Row>(...values: Value[] | [Bindings]): T | undefined;
        all<T = Row>(...values: Value[] | [Bindings]): T[];
        run(...values: Value[] | [Bindings]): { changes: number; lastInsertRowid: number | bigint };
        finalize(): void;
        [Symbol.dispose](): void;
    }
    export interface Transaction<F extends (...args: any[]) => any> {
        (...args: Parameters<F>): ReturnType<F>;
        deferred: Transaction<F>;
        immediate: Transaction<F>;
        exclusive: Transaction<F>;
    }
    export class Database {
        constructor(path?: string, options?: { readonly?: boolean });
        readonly inTransaction: boolean;
        exec(sql: string): void;
        prepare(sql: string): Statement;
        query(sql: string): Statement;
        /** Runs `fn` in a transaction, or a savepoint when nested. `fn` must be synchronous. */
        transaction<F extends (...args: any[]) => any>(fn: F): Transaction<F>;
        /** A consistent, compacted copy (VACUUM INTO); the target must not exist. */
        backup(path: string): void;
        close(): void;
        [Symbol.dispose](): void;
    }
    export const version: string;
}
