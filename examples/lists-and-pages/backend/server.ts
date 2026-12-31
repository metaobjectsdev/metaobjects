// A stand-in for the API an application already has: its own paths, its own parameter names, pages
// by cursor. Everything is in memory; none of it is what this example is about.
import { fileURLToPath } from "node:url";

interface Course {
  id: number; title: string; status: "draft" | "published" | "retired"; price: number;
  teacherId: number; summary: string;
}
interface Lesson { id: number; courseId: number; name: string; minutes: number }

export interface Backend {
  readonly origin: string;
  /** Every request the API answered, as `GET /find-courses?size=50`. */
  readonly calls: string[];
  stop(): Promise<void>;
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const MOVES = { publish: { from: "draft", to: "published" }, retire: { from: "published", to: "retired" } } as const;

function seed() {
  const teachers = ["Ada Reed", "Ben Stone"].map((name, i) => ({ id: i + 1, name }));
  const tags = ["Beginner", "Outdoors"].map((label, i) => ({ id: i + 1, label }));
  const courses: Course[] = Array.from({ length: 65 }, (_, i) => ({
    id: i + 1,
    title: `Course ${String(i + 1).padStart(2, "0")}`,
    status: i % 5 === 0 ? "draft" : "published",
    price: 1500 + i * 100,
    teacherId: (i % 2) + 1,
    summary: `What course ${i + 1} covers.`,
  }));
  const lessons: Lesson[] = courses.flatMap((c) =>
    ["First steps", "Practice", "Review"].map((name, i) => ({ id: c.id * 10 + i, courseId: c.id, name, minutes: 20 + i * 10 })));
  return { teachers, tags, courses, lessons };
}

/** One page of `rows`: `words`, `order`, `size` and `from` of the query, and the whole count. */
function find(rows: readonly object[], query: URLSearchParams): Response {
  const words = query.get("words")?.toLowerCase();
  const [field = "", way] = (query.get("order") ?? "").split(" ");
  const value = (row: object, name: string): unknown => (row as Record<string, unknown>)[name];
  const own = [...query].filter(([name]) => !["words", "order", "size", "from"].includes(name));
  const hits = rows.filter((row) =>
    own.every(([name, wanted]) => wanted.split(",").includes(String(value(row, name)))) &&
    (words === undefined || JSON.stringify(Object.values(row)).toLowerCase().includes(words)));
  if (field !== "") {
    hits.sort((a, b) => String(value(a, field)).localeCompare(String(value(b, field)), "en", { numeric: true }) * (way === "desc" ? -1 : 1));
  }
  const start = Number(query.get("from") ?? 0);
  const end = start + Number(query.get("size") ?? 50);
  return Response.json({ items: hits.slice(start, end), count: hits.length, next: end < hits.length ? String(end) : null });
}

export async function startBackend(port = 0): Promise<Backend> {
  const db = seed();
  const calls: string[] = [];
  const built = await Bun.build({
    entrypoints: [`${ROOT}src/app.tsx`],
    target: "browser",
    conditions: ["bun"],
    define: { "process.env.NODE_ENV": JSON.stringify("development") },
  });
  if (!built.success) throw new AggregateError(built.logs, "The page did not build.");
  const script = await built.outputs[0]!.text();
  const css = await Bun.file(`${ROOT}src/app.css`).text();
  const page = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Courses</title><style>${css}</style><div id="app"></div><script type="module" src="/app.js"></script></html>`;

  const answer = (path: string, query: URLSearchParams, method: string): Response => {
    const lists: Record<string, readonly object[]> = {
      "/find-courses": db.courses, "/find-lessons": db.lessons, "/find-teachers": db.teachers, "/find-tags": db.tags,
    };
    if (lists[path] !== undefined) return find(lists[path], query);
    const [, kind, id, rest] = path.split("/");
    const missing = new Response("There is no such record.", { status: 404 });
    if (kind === "teacher") {
      const teacher = db.teachers.find((t) => t.id === Number(id));
      return teacher === undefined ? missing : Response.json(teacher);
    }
    const course = kind === "course" ? db.courses.find((c) => c.id === Number(id)) : undefined;
    if (course === undefined) return missing;
    if (method === "DELETE") {
      db.courses.splice(db.courses.indexOf(course), 1);
      return Response.json({ deleted: true });
    }
    if (rest === "tags") return find([db.tags[course.id % 2]!], query);
    if (method === "POST" && (rest === "publish" || rest === "retire")) {
      if (course.status !== MOVES[rest].from) return new Response("The course has moved on.", { status: 409 });
      course.status = MOVES[rest].to;
    }
    return Response.json(course);
  };

  const server = Bun.serve({
    port,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname, searchParams, search } = new URL(request.url);
      if (pathname === "/app.js") return new Response(script, { headers: { "content-type": "text/javascript" } });
      if (!pathname.startsWith("/backend/")) return new Response(page, { headers: { "content-type": "text/html" } });
      const path = pathname.slice("/backend".length);
      calls.push(`${request.method} ${path}${decodeURIComponent(search)}`);
      return answer(path, searchParams, request.method);
    },
  });
  return { origin: `http://127.0.0.1:${server.port}`, calls, stop: () => server.stop(true) };
}
