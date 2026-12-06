/** Browser stand-in for node:fs (the Groww token file cache is off in the app: GROWW_TOKEN_CACHE_FILE=off). */
export function readFileSync(): string { throw new Error("No file system in the app"); }
export function writeFileSync(): void { /* no file system in the app */ }
export function existsSync(): boolean { return false; }
export default { readFileSync, writeFileSync, existsSync };
