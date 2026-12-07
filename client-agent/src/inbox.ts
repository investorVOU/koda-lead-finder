import { z } from "zod";
import { randomUUID } from "node:crypto";
import { Resend } from "resend";
import type { Config, Settings } from "./config.js";
import { activity, profile, type Database } from "./db.js";
import { classify } from "./intelligence.js";
import { suppressBusiness } from "./compliance.js";
import { seal, unseal, hash } from "./security.js";
import { enqueue } from "./queue.js";
import { apiJson } from "./network.js";
import { gmailToken } from "./providers.js";
import { mailbox } from "./email-identity.js";
import { providerHealth } from "./outreach.js";
import { aiJson } from "./ai.js";
import { inboundEvidence } from "./evidence.js";
import { ingest, normalizeContact } from "./leads.js";
import { readableHtml } from "./message-content.js";
import {
  pricingProfiles,
  publicPricingContext,
  selectPricingProfile,
  pricingReply,
  storeValuation,
  estimateOpportunity,
} from "./pricing.js";

export const inboundSchema = z.object({
  provider: z.string().min(1).max(50),
  id: z.string().min(1).max(500),
  channel: z.enum(["email", "whatsapp"]),
  from: z.string().min(3).max(500),
  text: z.string().max(30000),
  subject: z.string().max(300).default(""),
  to: z.string().email().optional(),
  receivedAt:z.string().datetime().optional().refine(value=>!value||Date.parse(value)<=Date.now()+300000,"Incoming timestamp is in the future"),
  threadId: z.string().max(500).optional(),
  messageId: z.string().max(500).optional(),
  inReplyTo: z.string().max(500).optional(),
  media: z.object({ id: z.string(), type: z.string() }).optional(),
});
export async function receive(db: Database, c: Config, raw: unknown) {
  const input = inboundSchema.parse(raw);
  const address =
    input.channel === "email"
      ? input.from.trim().toLowerCase()
      : `+${input.from.replace(/\D/g, "")}`;
  normalizeContact(input.channel,address);
  let known=(await db.query("SELECT * FROM contacts WHERE address=$1 AND channel=ANY($2::text[]) ORDER BY channel DESC LIMIT 1",[address,input.channel==="whatsapp"?["whatsapp","phone"]:["email"]])).rows[0];
  if(known?.channel==="phone" && input.channel==="whatsapp") {
    known=(await db.query("UPDATE contacts SET channel='whatsapp' WHERE id=$1 RETURNING *",[known.id])).rows[0];
  }
  if(!known) await ingest(db,{name:address,country:"Unknown",source:`inbound:${input.provider}`,sourceUrl:`${c.APP_URL}/?page=${input.channel==="email"?"Mail":"WhatsApp"}`,contacts:[{channel:input.channel,address,sourceUrl:c.APP_URL,publicBusiness:false}]});
  return db.transaction(async (tx) => {
    const contact = (
      await tx.query("SELECT * FROM contacts WHERE channel=$1 AND address=$2", [
        input.channel,
        address,
      ])
    ).rows[0];
    if (!contact) {
      await activity(tx, "conversation", "Unmatched incoming sender requires mailbox review");
      return null;
    }
    const id = randomUUID();
    const inserted = await tx.query(
      `INSERT INTO messages(id,business_id,contact_id,channel,direction,kind,subject,body,status,provider,provider_id,thread_id,rfc_message_id,in_reply_to,media,created_at)
      VALUES($1,$2,$3,$4,'inbound','reply',$5,$6,'received',$7,$8,$9,$10,$11,$12,COALESCE($13::timestamptz,now())) ON CONFLICT(provider,provider_id) DO NOTHING RETURNING id`,
      [
        id,
        contact.business_id,
        contact.id,
        input.channel,
        input.subject,
        seal(input.text, c.ENCRYPTION_KEY),
        input.provider,
        input.id,
        input.threadId,
        input.messageId,
        input.inReplyTo,
        JSON.stringify(input.media ?? null),
        input.receivedAt,
      ],
    );
    if (!inserted.rows.length) return null;
    await inboundEvidence(tx,c,contact.business_id,id,input.text,input.channel,input.receivedAt);
    await tx.query(
      "UPDATE businesses SET last_inbound_at=GREATEST(last_inbound_at,COALESCE($2::timestamptz,now())),stage=CASE WHEN stage IN ('Suppressed','Won','Lost') THEN stage ELSE 'Responded' END WHERE id=$1",
      [contact.business_id,input.receivedAt],
    );
    await tx.query("UPDATE contacts SET last_inbound_at=GREATEST(last_inbound_at,COALESCE($2::timestamptz,now())) WHERE id=$1", [contact.id,input.receivedAt]);
    await tx.query(
      "UPDATE followups SET status='cancelled' WHERE business_id=$1 AND status IN ('pending','prepared')",
      [contact.business_id],
    );
    await tx.query(
      "UPDATE messages SET status='cancelled',blocked_reason='Recipient replied' WHERE business_id=$1 AND direction='outbound' AND kind='followup' AND status IN ('draft','queued')",
      [contact.business_id],
    );
    // Opt-out must be acted on immediately, independently of AI availability and worker pause.
    if (
      /unsubscrib|stop(?:\s|$)|remove me|do not contact|don't contact|not interested|no thanks|wrong contact/i.test(
        input.text,
      )
    )
      await suppressBusiness(tx, c, contact.business_id, "Recipient declined or opted out");
    await enqueue(tx, "conversation", { messageId: id }, `conversation:${id}`);
    await enqueue(tx, "notify", { type: input.channel === "email" ? "email_reply" : "whatsapp_reply", text: `Incoming ${input.channel} reply received. Open the private inbox to review.`, key: `incoming:${id}` }, `notify:incoming:${id}`);
    await activity(
      tx,
      "conversation",
      "Incoming message stored; follow-ups cancelled",
      contact.business_id,
    );
    return id;
  });
}
export async function conversation(db: Database, c: Config, s: Settings, messageId: string) {
  const m = (
    await db.query("SELECT * FROM messages WHERE id=$1 AND direction='inbound'", [messageId])
  ).rows[0];
  if (!m) return;
  if (
    (
      await db.query("SELECT 1 FROM messages WHERE kind=$1 AND status<>'cancelled'", [
        `reply:${m.id}`,
      ])
    ).rows.length
  )
    return;
  const lead = (await db.query("SELECT * FROM businesses WHERE id=$1", [m.business_id])).rows[0];
  const p = await profile(db);
  const prices = await pricingProfiles(db);
  const incoming = unseal(m.body, c.ENCRYPTION_KEY);
  const context = publicPricingContext(lead, prices);
  const decision = m.classification
    ? { classification: m.classification, explanation: "Persisted decision" }
    : await classify(db, c, s, incoming, context);
  await db.query("UPDATE messages SET classification=$2 WHERE id=$1", [
    messageId,
    decision.classification,
  ]);
  if (["unsubscribe", "not_interested", "wrong_contact"].includes(decision.classification)) {
    await db.transaction((tx) => suppressBusiness(tx, c, lead.id, decision.classification));
    return;
  }
  const requiresHuman =
    ["human", "technical", "delivery_failure", "spam", "not_ready"].includes(
      decision.classification,
    ) || !!m.media;
  if (requiresHuman) {
    await db.query("UPDATE businesses SET takeover=true WHERE id=$1", [lead.id]);
    await enqueue(
      db,
      "notify",
      { type: "agent_error", text: `Human review needed: ${lead.name} (${decision.classification}).` },
      `notify:human:${m.id}`,
    );
    return;
  }
  if (decision.classification === "out_of_office") return;
  if (["interested", "pricing", "meeting"].includes(decision.classification)) {
    await db.query(
      "UPDATE businesses SET stage='Interested' WHERE id=$1 AND stage NOT IN ('Suppressed','Won','Lost')",
      [lead.id],
    );
    await enqueue(
      db,
      "notify",
      {
        type: decision.classification === "meeting" ? "meeting" : decision.classification === "pricing" ? "proposal_request" : "interested",
        text: `${lead.name}: ${decision.classification}. Open the private inbox to review the conversation.`,
      },
      `notify:reply:${m.id}`,
    );
  }
  if (lead.takeover || s.paused || s.mode === "research" || lead.stage === "Suppressed") return;
  if (
    ["interested", "pricing"].includes(decision.classification) &&
    !lead.project_requirements?.confirmed
  ) {
    const regional = selectPricingProfile(lead, prices);
    const ids = regional?.services.filter((x) => x.enabled).map((x) => x.id) ?? [];
    if (ids.length && incoming.length >= 30) {
      const schema = z
        .object({
          serviceId: z
            .string()
            .nullable()
            .refine((v) => v === null || ids.includes(v)),
          scope: z.string().max(3000),
        })
        .strict();
      const extracted = await aiJson(
        db,
        c,
        s,
        schema,
        {
          type: "object",
          properties: {
            serviceId: { type: ["string", "null"], enum: [...ids, null] },
            scope: { type: "string" },
          },
          required: ["serviceId", "scope"],
          additionalProperties: false,
        },
        "Extract only explicit project requirements from this reply. Select a matching service ID if clear. If requirements/features are not supplied, return an empty scope and null service. Do not infer budget, country, prices or commitments.",
        {
          message: incoming,
          knownScope: lead.project_requirements,
          services: regional!.services
            .filter((x) => x.enabled)
            .map((x) => ({ id: x.id, name: x.name })),
          communication: context,
        },
      );
      if (extracted?.scope && extracted.serviceId) {
        lead.project_requirements = {
          ...lead.project_requirements,
          serviceId: extracted.serviceId,
          scope: extracted.scope,
          confirmed: false,
        };
        await db.query("UPDATE businesses SET project_requirements=$2 WHERE id=$1", [
          lead.id,
          JSON.stringify(lead.project_requirements),
        ]);
        await storeValuation(db, lead, prices, extracted.serviceId);
      }
    }
  }
  if (
    ["interested", "pricing"].includes(decision.classification) &&
    lead.project_requirements?.scope?.length >= 30 &&
    selectPricingProfile(lead, prices)
  )
    await enqueue(
      db,
      "proposal",
      { businessId: lead.id },
      `auto-proposal:${lead.id}:${hash(JSON.stringify(lead.project_requirements))}`,
    );
  let text = "";
  switch (decision.classification) {
    case "pricing":
      text = pricingReply(lead, prices, lead.project_requirements?.serviceId);
      break;
    case "portfolio":
      text = p.portfolio.length
        ? `Here are relevant examples from my portfolio:\n${p.portfolio
            .slice(0, 3)
            .map((x) => `${x.title}: ${x.url}\n${x.description}`)
            .join("\n\n")}`
        : "Could you share a little more about your project so I can respond with relevant information?";
      break;
    case "meeting":
      text = p.bookingUrl
        ? `You can choose a time using my booking link: ${p.bookingUrl}\n\n${p.availability}`
        : "What time zone are you in, and which times would work for a brief discussion? I will confirm availability personally.";
      break;
    case "interested":
      text = `Thanks for getting back to me. What would you like to improve, which features matter most, and what budget range and timeline do you have in mind?`;
      break;
    default:
      return;
  }
  text += `\n\n${p.name}\n${p.businessName}\n${p.postalAddress}\nLet me know if you prefer no further messages.`;
  await db.transaction(async (tx) => {
    // Exactly one response per received provider message.
    await tx.query("SELECT pg_advisory_xact_lock(hashtext($1))", [m.id]);
    const exists = (
      await tx.query(
        "SELECT 1 FROM messages WHERE kind=$1 AND business_id=$2 AND status<>'cancelled'",
        [`reply:${m.id}`, lead.id],
      )
    ).rows.length;
    if (exists) return;
    const snapshot =
      decision.classification === "pricing" && lead.project_requirements?.scope?.length >= 30
        ? estimateOpportunity(lead, prices, lead.project_requirements?.serviceId)
        : null;
    const id = randomUUID();
    await tx.query(
      "INSERT INTO messages(id,business_id,contact_id,channel,direction,kind,subject,body,status,in_reply_to,thread_id,pricing_snapshot) VALUES($1,$2,$3,$4,'outbound',$5,$6,$7,$8,$9,$10,$11)",
      [
        id,
        lead.id,
        m.contact_id,
        m.channel,
        `reply:${m.id}`,
        m.subject.startsWith("Re: ") ? m.subject : `Re: ${m.subject}`,
        seal(text, c.ENCRYPTION_KEY),
        s.mode === "autonomous" ? "queued" : "draft",
        m.rfc_message_id,
        m.thread_id,
        JSON.stringify(snapshot),
      ],
    );
    if (s.mode === "autonomous") await enqueue(tx, "send", { messageId: id }, `send:${id}`);
  });
}
export async function processEvent(db: Database, c: Config, s: Settings, eventId: string) {
  const event = (await db.query("SELECT * FROM provider_events WHERE id=$1", [eventId])).rows[0];
  if (!event || event.processed_at) return;
  const payload = JSON.parse(unseal(event.payload, c.ENCRYPTION_KEY));
  const updateDelivery=async(provider:string,providerId:string,status:string)=>{
    await db.query(`UPDATE messages SET delivery_status=$3 WHERE provider=$1 AND provider_id=$2
      AND (delivery_status IS NULL OR CASE delivery_status WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 WHEN 'accepted' THEN 1 ELSE 0 END <= CASE $3 WHEN 'read' THEN 4 WHEN 'delivered' THEN 3 WHEN 'sent' THEN 2 ELSE 5 END)`,[provider,providerId,status]);
  };
  if(event.provider==="resend" && ["email.delivered","email.bounced","email.complained","email.failed"].includes(payload.type)) await updateDelivery("resend",payload.data?.email_id,payload.type.slice(6));
  if(event.kind!=="incoming"&&["email.delivered","email.failed","email.bounced","email.complained","delivered","read"].includes(event.kind)) await updateDelivery(event.provider,event.provider_id,event.kind.replace(/^email\./,""));
  if (event.provider === "resend") {
    if (payload.type === "email.received") {
      const result = await new Resend(c.integrations.RESEND_API_KEY).emails.receiving.get(
        payload.data.email_id,
      );
      if (result.error || !result.data) throw new Error("Unable to fetch incoming Resend message");
      const data = result.data as any;
      const target = c.integrations.RESEND_REPLY_TO?.toLowerCase();
      if (target && (Array.isArray(data.to) ? data.to : [data.to]).some((to: string) => String(to).toLowerCase() === target))
        await db.query("INSERT INTO cursors(key,value) VALUES('email-inbound:resend',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({mailboxHash:hash(target),credentialHash:hash(c.integrations.RESEND_WEBHOOK_SECRET??""),at:new Date().toISOString()})]);
      const from =
        String(data.from ?? payload.data.from).match(/<([^>]+)>/)?.[1] ??
        String(data.from ?? payload.data.from);
      const headers = data.headers ?? {};
      await receive(db, c, {
        provider: "resend",
        id: payload.data.email_id,
        channel: "email",
        from,
        text: data.text || (data.html ? readableHtml(data.html):""),
        subject: data.subject ?? "",
        messageId: data.message_id ?? payload.data.message_id,
        inReplyTo: headers["in-reply-to"] ?? undefined,
      });
    } else if (["email.bounced", "email.complained"].includes(payload.type)) {
      const m = (
        await db.query(
          "SELECT business_id FROM messages WHERE provider='resend' AND provider_id=$1",
          [payload.data.email_id],
        )
      ).rows[0];
      if (m) await db.transaction((tx) => suppressBusiness(tx, c, m.business_id, payload.type));
    }
  } else if (event.provider === "whatsapp") {
    for (const entry of payload.entry ?? [])
      for (const change of entry.changes ?? []) {
        if (change.value?.metadata?.phone_number_id !== c.integrations.WHATSAPP_PHONE_NUMBER_ID)
          continue;
        for(const status of change.value?.statuses??[]) if(["sent","delivered","read","failed"].includes(status.status)) await updateDelivery("whatsapp",status.id,status.status);
        for (const m of change.value?.messages ?? []) {
          const media = ["image", "document", "audio", "video", "sticker"].includes(m.type)
            ? { id: m[m.type]?.id, type: m.type }
            : undefined;
          await receive(db, c, {
            provider: "whatsapp",
            id: m.id,
            channel: "whatsapp",
            from: m.from,
            ...(m.timestamp ? {receivedAt:new Date(Number(m.timestamp)*1000).toISOString()}:{}),
            text:
              m.text?.body ??
              m.button?.text ??
              m.interactive?.button_reply?.title ??
              (media ? "[Incoming media requires human review]" : "[Unsupported incoming message]"),
            media,
          });
        }
      }
  } else if (event.kind === "incoming") await receive(db, c, payload);
  else if (["email.bounced", "email.complained"].includes(event.kind)) {
    const m = (
      await db.query("SELECT business_id FROM messages WHERE provider=$1 AND provider_id=$2", [
        event.provider,
        event.provider_id,
      ])
    ).rows[0];
    if (m) await db.transaction((tx) => suppressBusiness(tx, c, m.business_id, event.kind));
  }
  await db.query("UPDATE provider_events SET processed_at=now() WHERE id=$1", [eventId]);
  await providerHealth(db, c, s);
}
export function gmailText(part: any): string {
  const collect=(node:any,type:string):string[]=>{
    if(node.filename)return [];
    if(node.mimeType===type&&node.body?.data)return [Buffer.from(node.body.data,"base64url").toString("utf8")];
    return (node.parts??[]).flatMap((child:any)=>collect(child,type));
  };
  const plain=collect(part,"text/plain");
  return plain.length ? plain.join("\n") : collect(part,"text/html").map(readableHtml).join("\n");
}
export async function pollGmail(db: Database, c: Config) {
  if (!c.integrations.GMAIL_REFRESH_TOKEN) return;
  const access = await gmailToken(c);
  const profile = await apiJson("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${access}` } });
  const mailboxHash = hash(mailbox(profile.emailAddress));
  const scan=(await db.query("SELECT value FROM cursors WHERE key='gmail-scan'")).rows[0]?.value;
  const since=scan?.since ?? Math.floor((Date.now()-7*86400000)/1000);
  const startedAt=scan?.startedAt ?? new Date().toISOString();
  const query=new URLSearchParams({q:`in:inbox after:${since}`,maxResults:"50",...(scan?.pageToken?{pageToken:scan.pageToken}:{})});
  const data = await apiJson(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?${query}`,
    { headers: { Authorization: `Bearer ${access}` } },
  );
  for (const item of data.messages ?? []) {
    if (
      (
        await db.query("SELECT 1 FROM messages WHERE provider='gmail' AND provider_id=$1", [
          item.id,
        ])
      ).rows.length
    )
      continue;
    const m = await apiJson(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${item.id}?format=full`,
      { headers: { Authorization: `Bearer ${access}` } },
    );
    const headers = Object.fromEntries(
      (m.payload?.headers ?? []).map((x: any) => [x.name.toLowerCase(), x.value]),
    );
    const from = String(headers.from ?? "").match(/<([^>]+)>/)?.[1] ?? headers.from;
    if (!from) continue;
    await receive(db, c, {
      provider: "gmail",
      id: m.id,
      channel: "email",
      from,
      text: gmailText(m.payload).slice(0, 30000),
      subject: String(headers.subject ?? "").slice(0, 300),
      threadId: m.threadId,
      messageId: headers["message-id"],
      inReplyTo: headers["in-reply-to"],
      ...(m.internalDate?{receivedAt:new Date(Number(m.internalDate)).toISOString()}:{}),
    });
  }
  const next=data.nextPageToken ? {since,startedAt,pageToken:data.nextPageToken} : {since:Math.floor(Date.parse(startedAt)/1000)-86400};
  await db.query("INSERT INTO cursors(key,value) VALUES('gmail-scan',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value",[JSON.stringify(next)]);
  if(data.nextPageToken)await enqueue(db,"gmail",{},`gmail-page:${data.nextPageToken}:${startedAt}`);
  await db.query("INSERT INTO cursors(key,value) VALUES('gmail-last-success',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({ at: new Date().toISOString() })]);
  await db.query("INSERT INTO cursors(key,value) VALUES('gmail-mailbox',$1) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value", [JSON.stringify({mailboxHash,at:new Date().toISOString()})]);
}
