declare module "test" {
    type Fn = () => void | Promise<void>;
    interface TestFn {
        (name: string, fn: Fn): void;
        skip(name: string, fn?: Fn): void;
        only(name: string, fn: Fn): void;
        todo(name: string): void;
    }
    interface DescribeFn {
        /** `fn` must be synchronous. */
        (name: string, fn: () => void): void;
        skip(name: string, fn: () => void): void;
        only(name: string, fn: () => void): void;
    }
    export const test: TestFn;
    export const it: TestFn;
    export const describe: DescribeFn;
    export function beforeAll(fn: Fn): void;
    export function afterAll(fn: Fn): void;
    export function beforeEach(fn: Fn): void;
    export function afterEach(fn: Fn): void;
    export class AssertionError extends Error {}
    export function assert(condition: unknown, message?: string): asserts condition;
    export function assertEquals<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    export function assertNotEquals(actual: unknown, expected: unknown, message?: string): void;
    export function assertStrictEquals<T>(actual: unknown, expected: T, message?: string): asserts actual is T;
    export function assertMatch(text: string, pattern: RegExp, message?: string): void;
    type ErrorClass<E extends Error> = new (...args: any[]) => E;
    export function assertThrows<E extends Error = Error>(fn: () => unknown, ErrorClass?: ErrorClass<E>, includes?: string): E;
    export function assertRejects<E extends Error = Error>(
        fn: (() => PromiseLike<unknown>) | PromiseLike<unknown>,
        ErrorClass?: ErrorClass<E>,
        includes?: string,
    ): Promise<E>;
    export function fail(message?: string): never;
    /** Internal: the `bkr test` runner's entry point. */
    export function __run(args: string[]): Promise<void>;
}
