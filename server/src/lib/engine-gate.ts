/**
 * Whether THIS process may place trades and manage exits right now. The server always may (ENGINE=on);
 * the Android app may only while it holds the engine lease (one device trades at a time, see
 * client/src/engine/lease.ts), so two phones never place or exit the same setup twice.
 */
let gate: () => boolean = () => true;
export const engineAllowed = () => gate();
export function setEngineGate(next: (() => boolean) | null) { gate = next ?? (() => true); }
