import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Config } from "./config.js";
import { activity, profile, settings, type Database } from "./db.js";
import { getLead } from "./leads.js";
import { seal } from "./security.js";
import { contactPolicy, suppressBusiness } from "./compliance.js";
import { initialText } from "./outreach.js";
export function whatsAppLink(phone: string, message: string) {
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) throw new Error("International phone number required");
  return `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(message)}`;
}
export function manualWhatsAppApi(app: FastifyInstance, db: Database, c: Config) {
  app.get("/api/leads/:id/whatsapp-manual", async (req) => {
    const id = z
      .string()
      .uuid()
      .parse((req.params as any).id);
    const lead = await getLead(db, id);
    if (!lead) throw Object.assign(new Error("Business not found"), { statusCode: 404 });
    const p = await profile(db);
    const s = await settings(db);
    const finding = lead.audits
      .flatMap((a: any) => a.findings ?? [])
      .find((f: any) => f.verified && f.id !== "audit-unavailable");
    const message =
      finding && p.name && p.bio
        ? initialText(lead, p, finding, finding.service, s)
        : `Hello ${lead.name} team,\n\nI found your business through ${lead.source_url}. I would like to ask whether your team is currently considering a website or software project. If so, I would be happy to learn about your requirements.\n\n${p.name || ""}\n${p.businessName || ""}\n\nIf this is not relevant, please let me know and I will not follow up.`;
    const contacts = [];
    for (const ct of lead.contacts.filter(
      (x: any) => ["phone", "whatsapp"].includes(x.channel) && x.public_business,
    )) {
      const decision = await contactPolicy(db, c, s, lead, { ...ct, channel: "whatsapp" });
      const allowed = decision.allowed && !s.operation.emergencyStop;
      contacts.push({
        id: ct.id,
        phone: ct.address,
        sourceUrl: ct.source_url,
        explicitWhatsAppLink: ct.channel === "whatsapp",
        eligible: allowed,
        reason: s.operation.emergencyStop ? "Emergency stop active" : decision.reason,
        message,
        url: allowed ? whatsAppLink(ct.address, message) : null,
      });
    }
    return {
      contacts,
      history: (
        await db.query(
          "SELECT id,contact_id,outcome,created_at FROM manual_communications WHERE business_id=$1 ORDER BY created_at DESC LIMIT 50",
          [id],
        )
      ).rows,
      note: "Opening WhatsApp prefills a message only. It does not send it or prove this phone has a WhatsApp account. Record the actual outcome yourself. No Meta credentials are required.",
    };
  });
  app.post("/api/leads/:id/whatsapp-manual/outcome", async (req) => {
    const id = z
      .string()
      .uuid()
      .parse((req.params as any).id);
    const input = z
      .object({
        contactId: z.string().uuid(),
        outcome: z.enum([
          "opened",
          "sent_manually",
          "replied",
          "interested",
          "not_interested",
          "opt_out",
          "not_on_whatsapp",
        ]),
        message: z.string().max(6000).default(""),
      })
      .strict()
      .parse(req.body);
    const ct = (
      await db.query(
        "SELECT * FROM contacts WHERE id=$1 AND business_id=$2 AND channel IN ('phone','whatsapp')",
        [input.contactId, id],
      )
    ).rows[0];
    if (!ct) throw Object.assign(new Error("Public phone contact not found"), { statusCode: 404 });
    await db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO manual_communications(business_id,contact_id,outcome,encrypted_message) VALUES($1,$2,$3,$4)",
        [id, ct.id, input.outcome, seal(input.message, c.ENCRYPTION_KEY)],
      );
      if (["not_interested", "opt_out"].includes(input.outcome))
        await suppressBusiness(tx, c, id, "Owner recorded manual WhatsApp opt-out");
      if (input.outcome === "sent_manually") {
        await tx.query(
          "UPDATE businesses SET contacted_channel='whatsapp',takeover=true WHERE id=$1",
          [id],
        );
        await tx.query(
          "UPDATE followups SET status='cancelled' WHERE business_id=$1 AND status='pending'",
          [id],
        );
      }
      if (input.outcome === "interested")
        await tx.query(
          "UPDATE businesses SET stage='Interested',takeover=true WHERE id=$1 AND stage NOT IN ('Suppressed','Lost','Won')",
          [id],
        );
      await activity(tx, "whatsapp-manual", "Owner recorded manual communication outcome", id, {
        outcome: input.outcome,
      });
    });
    return { ok: true };
  });
}
