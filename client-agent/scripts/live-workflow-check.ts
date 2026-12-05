import { loadConfig } from "../src/config.js";
import { connect, settings } from "../src/db.js";
import { qualify } from "../src/intelligence.js";
import { generateProposal, proposalPdf } from "../src/proposals.js";
import { contactRows, exportContacts } from "../src/email-finder.js";
import { DeferredJob } from "../src/ai.js";
import { enqueue } from "../src/queue.js";
import { mkdir, writeFile } from "node:fs/promises";
const c = loadConfig();
if (c.OUTBOUND_ENABLED !== "false" || c.DRY_RUN !== "true")
  throw new Error("Live verification requires disabled outbound");
let db = connect(c.DATABASE_URL);
try {
  const s = { ...(await settings(db)), paused: false };
  const lead = (
    await db.query(
      "SELECT b.id FROM businesses b WHERE EXISTS(SELECT 1 FROM audits WHERE business_id=b.id) ORDER BY score DESC,discovered_at DESC LIMIT 1",
    )
  ).rows[0];
  if (!lead) throw new Error("Run the live discovery check first");
  let aiDeferred = false;
  try {
    await qualify(db, c, s, lead.id);
    await generateProposal(db, c, s, lead.id);
  } catch (e) {
    if (!(e instanceof DeferredJob)) throw e;
    aiDeferred = true;
    await enqueue(
      db,
      "qualify",
      { businessId: lead.id },
      `live-deferred:${lead.id}`,
      new Date(Date.now() + e.delaySeconds * 1000),
    );
  }
  const contacts = await contactRows(db, c, { scope: "research" });
  const exported: Record<string, number> = {};
  for (const type of ["csv", "xlsx", "txt", "json"] as const) {
    const file = await exportContacts(contacts, type);
    exported[type] = file.body.length;
  }
  const proposal = (
    await db.query(
      "SELECT content FROM proposals WHERE business_id=$1 ORDER BY created_at DESC LIMIT 1",
      [lead.id],
    )
  ).rows[0];
  const pdfBytes = proposal ? proposalPdf(proposal.content).length : 0;
  const usage = (
    await db.query(
      "SELECT model,count(*)::int requests,sum(input_tokens)::int input_tokens,sum(output_tokens)::int output_tokens FROM usage WHERE provider='groq' GROUP BY model",
    )
  ).rows;
  const before = (await db.query("SELECT count(*)::int n FROM businesses")).rows[0].n;
  await db.close();
  db = connect(c.DATABASE_URL);
  const after = (await db.query("SELECT count(*)::int n FROM businesses")).rows[0].n;
  const report = {
    checkedAt: new Date().toISOString(),
    persistedBusinesses: after,
    reconnectedWithoutDataLoss: before === after,
    publicContacts: contacts.length,
    exportsBytes: exported,
    proposalPdfBytes: pdfBytes,
    groqUsage: usage,
    aiDeferred,
    realOutboundMessages: (
      await db.query(
        "SELECT count(*)::int n FROM messages WHERE direction='outbound' AND status='sent'",
      )
    ).rows[0].n,
  };
  await mkdir(".tmp", { recursive: true });
  await writeFile(".tmp/live-workflow-report.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await db.close();
}
