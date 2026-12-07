declare module "crypto" {
    type Bytes = ArrayBuffer | ArrayBufferView;
    export function randomBytes(size: number): Uint8Array<ArrayBuffer>;
    export function sha256(input: string | Bytes): Uint8Array<ArrayBuffer>;
    export function hex(bytes: Uint8Array): string;
    export function timingSafeEqual(a: Bytes, b: Bytes): boolean;
    /** Argon2id, encoded with its parameters and salt. */
    export function hashPassword(password: string): Promise<string>;
    export function verifyPassword(password: string, encoded: string): Promise<boolean>;
    export const subtle: SubtleCrypto;
}
