import { startBackend } from "./server.ts";

const { origin } = await startBackend(Number(process.env.PORT ?? 4320));
console.log(`${origin}/courses`);
