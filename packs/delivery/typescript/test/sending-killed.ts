// Run by sending.test.ts as a test process of its own, to be killed: one script that keeps two
// busy loops running, the second in a process group of its own. SENDING_MARK names them.
import { test } from "bun:test";
import { checkout } from "./sending.js";

const spin = `bash -c 'while (( SECONDS < 20 )); do :; done' ${process.env["SENDING_MARK"]}`;

test("runs until it is killed", async () => {
  await checkout(new Map([["deploy.sh", process.env["SENDING_MARK"] === undefined ? "true\n" : `timeout 60 ${spin} & ${spin}\n`]])).run("deploy.sh");
});
