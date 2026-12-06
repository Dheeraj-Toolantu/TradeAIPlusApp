import { beforeEach, vi } from "vitest";
import { clearLocalOrderStore } from "../src/lib/firestore-orders";

/**
 * Tests run without a network: Firestore is replaced by a small in-memory store with the same API
 * subset the app uses (doc / collection / getDoc / getDocs / setDoc with merge / deleteDoc / query with
 * where-in, orderBy and limit). The source files keep their real `firebase/firestore` imports.
 */
type Data = Record<string, unknown>;
const memory = ((globalThis as typeof globalThis & { __memoryFirestore?: Map<string, Map<string, Data>> }).__memoryFirestore ??= new Map());
const table = (name: string) => { let rows = memory.get(name); if (!rows) { rows = new Map(); memory.set(name, rows); } return rows; };

type DocRef = { kind: "doc"; collection: string; id: string };
type Constraint = { type: "where"; field: string; op: string; value: unknown } | { type: "orderBy"; field: string; direction: "asc" | "desc" } | { type: "limit"; count: number };
type QueryRef = { kind: "query"; collection: string; constraints: Constraint[] };
type CollectionRef = { kind: "collection"; collection: string };

vi.mock("../src/lib/firebase", () => ({ db: {}, app: {}, firebaseConfig: {} }));
vi.mock("firebase/firestore", () => {
  const snapshotOf = (collection: string, id: string) => {
    const data = table(collection).get(id);
    return { id, exists: () => data !== undefined, data: () => (data ? structuredClone(data) : undefined) };
  };
  return {
    getFirestore: () => ({}),
    serverTimestamp: () => new Date().toISOString(),
    doc: (_db: unknown, collection: string, id: string): DocRef => ({ kind: "doc", collection, id }),
    collection: (_db: unknown, collection: string): CollectionRef => ({ kind: "collection", collection }),
    where: (field: string, op: string, value: unknown): Constraint => ({ type: "where", field, op, value }),
    orderBy: (field: string, direction: "asc" | "desc" = "asc"): Constraint => ({ type: "orderBy", field, direction }),
    limit: (count: number): Constraint => ({ type: "limit", count }),
    query: (ref: CollectionRef, ...constraints: Constraint[]): QueryRef => ({ kind: "query", collection: ref.collection, constraints }),
    getDoc: async (ref: DocRef) => snapshotOf(ref.collection, ref.id),
    setDoc: async (ref: DocRef, data: Data, options?: { merge?: boolean }) => {
      const rows = table(ref.collection);
      rows.set(ref.id, structuredClone(options?.merge ? { ...(rows.get(ref.id) ?? {}), ...data } : data));
    },
    deleteDoc: async (ref: DocRef) => { table(ref.collection).delete(ref.id); },
    getDocs: async (ref: QueryRef | CollectionRef) => {
      let rows = [...table(ref.collection).entries()];
      for (const constraint of ref.kind === "query" ? ref.constraints : []) {
        if (constraint.type === "where" && constraint.op === "in") rows = rows.filter(([, data]) => (constraint.value as unknown[]).includes(data[constraint.field]));
        if (constraint.type === "orderBy") rows.sort(([, a], [, b]) => String(a[constraint.field]).localeCompare(String(b[constraint.field])) * (constraint.direction === "desc" ? -1 : 1));
        if (constraint.type === "limit") rows = rows.slice(0, constraint.count);
      }
      return { docs: rows.map(([id]) => snapshotOf(ref.collection, id)) };
    },
  };
});

// Each test starts from an empty database and order cache (no positions left open by an earlier test).
beforeEach(() => { memory.clear(); clearLocalOrderStore(); });
