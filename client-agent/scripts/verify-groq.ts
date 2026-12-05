import { inheritedEnvironment } from "../src/config.js";
const e = inheritedEnvironment(process.env);
if (!e.GROQ_API_KEY) throw new Error("GROQ_API_KEY is not configured");
const response = await fetch(`${e.GROQ_BASE_URL ?? "https://api.groq.com/openai/v1"}/models`, {
  headers: { Authorization: `Bearer ${e.GROQ_API_KEY}` },
  signal: AbortSignal.timeout(20000),
});
if (!response.ok) throw new Error(`Groq models endpoint returned HTTP ${response.status}`);
const data = (await response.json()) as { data: { id: string; active: boolean }[] };
for (const name of ["openai/gpt-oss-20b", "openai/gpt-oss-120b"]) {
  const model = data.data.find((x) => x.id === name);
  console.log(`${name}: ${model && model.active !== false ? "available" : "unavailable"}`);
}
