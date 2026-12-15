/** Browser stand-in for node:path (only join is used, and only by the disabled token file cache). */
export const join = (...parts: string[]) => parts.join("/").replace(/\/+/g, "/");
export default { join };
