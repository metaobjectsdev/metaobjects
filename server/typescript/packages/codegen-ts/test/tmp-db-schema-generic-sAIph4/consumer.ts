import { drizzle } from "drizzle-orm/sqlite-proxy";
import * as schema from "./WorkItem";
import { findWorkItemById, listWorkItems } from "./WorkItem.queries";

// eslint-disable-next-line @typescript-eslint/no-unused-vars
const callback = async () => ({ rows: [] as never[] });

export const db = drizzle(callback, { schema });

export const one = await findWorkItemById(db, 1);
export const many = await listWorkItems(db, { limit: 10 });
// `schema` is referenced above; keep the namespace import load-bearing.
