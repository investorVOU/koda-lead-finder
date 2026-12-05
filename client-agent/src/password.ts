import { passwordHash } from "./security.js";
import { createInterface } from "node:readline/promises";
const input = createInterface({ input: process.stdin, output: process.stdout });
const password = await input.question(
  "New dashboard password (visible locally, at least 14 characters): ",
);
input.close();
if (password.length < 14) throw new Error("Use at least 14 characters");
console.log(passwordHash(password));
