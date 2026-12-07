import * as cheerio from "cheerio";
import { z } from "zod";
import type { FastifyInstance } from "fastify";
import type { Config } from "./config.js";
import { activity, type Database, type Db } from "./db.js";
import { crawl } from "./network.js";
import { enqueue } from "./queue.js";
import { seal, unseal } from "./security.js";

export function discoverSignals(text: string, url: string, publishedAt: string | null = null) {
  const sentences = text.split(/(?<=[.!?])\s+|[\r\n]+/).map(x => x.trim()).filter(Boolean);
  return sentences.filter(line =>
    /(?:looking for|seeking|need(?:ing)?|hiring|request(?:ing)?|inviting|open (?:request|rfq|rfp))\b/i.test(line) &&
    /(?:web(?:site)?|mobile|app|software|freelance|web3|blockchain|AI|automation)\b.*(?:developer|development|redesign|services|proposal|quotation|quote|solution)|(?:developer|development).*?(?:web|mobile|software|app|freelance)/i.test(line) &&
    !/\b(?:not looking|no longer|closed|position filled|we offer|we provide|our services|how to find|tips for|are you looking|if you(?:'re| are) looking)\b/i.test(line)
  ).slice(0, 8).map(line => {
    const invitation = /(?:send|submit|email|contact|reply|respond|apply|reach out)\b/i.test(line);
    const channel = invitation ? /\b(?:whatsapp|wa\.me)\b/i.test(line) ? "whatsapp" : /\bemail\b|[\w.+-]+@[\w.-]+\.[a-z]{2,}/i.test(line) ? "email" : /\b(?:form|apply|submit)\b/i.test(line) ? "source_form" : "source_reply" : null;
    const service = /web3|blockchain/i.test(line) ? "Web3 development" : /AI|automation/i.test(line) ? "AI and automation" : /mobile|app developer/i.test(line) ? "Mobile app development" : /redesign/i.test(line) ? "Website redesign" : /web|website/i.test(line) ? "Website development" : "Software development";
    const date = publishedAt && Number.isFinite(Date.parse(publishedAt)) && Date.parse(publishedAt) <= Date.now() ? new Date(publishedAt).toISOString() : null;
    return { kind: "service_request", evidence: line.slice(0, 3000), sourceUrl: url, publishedAt: date, verified: !!date && Date.now()-Date.parse(date) < 90*86400000, requestedService: service, invitedChannel: channel, evidenceType: invitation ? "invitation_to_respond" : "buying_intent", confidence: invitation ? 0.9 : 0.75 };
  });
}
export async function storeSignals(db: Db, businessId: string, signals: ReturnType<typeof discoverSignals>) {
  for (const sig of signals) await db.query(
    `INSERT INTO signals(business_id,kind,evidence,source_url,published_at,verified,requested_service,invited_channel,evidence_type,confidence)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING`,
    [businessId,sig.kind,sig.evidence,sig.sourceUrl,sig.publishedAt,sig.verified,sig.requestedService,sig.invitedChannel,sig.evidenceType,sig.confidence]);
}
export async function discoverEvidence(db: Database, c: Config, businessId: string, sourceUrl?: string) {
  const lead = (await db.query("SELECT * FROM businesses WHERE id=$1", [businessId])).rows[0];
  if (!lead) return;
  const response = await crawl(sourceUrl ?? lead.source_url ?? lead.website);
  if (response.status !== 200) { await activity(db,"evidence","Evidence source unavailable",businessId); return; }
  const $ = cheerio.load(response.text);
  const date = $('meta[property="article:published_time"]').attr("content") ?? $('time[datetime]').first().attr("datetime") ?? null;
  $("script,style,noscript,nav,footer").remove();
  const signals = discoverSignals($("body").text().replace(/[ \t]+/g," "),response.url,date);
  await storeSignals(db,businessId,signals);
  await activity(db,"evidence","Source evidence checked",businessId,{count:signals.length});
  if (signals.length) await enqueue(db,"qualify",{businessId},`evidence-qualify:${businessId}:${Date.now()}`);
}
export async function inboundEvidence(db: Db,c: Config,businessId: string,messageId: string,text: string,channel: string,receivedAt?:string) {
  if (!/(?:need|looking|interested|inquir|consultation|quote|proposal|meeting|discuss|help with|can you|could you)/i.test(text) || /unsubscrib|do not contact|not interested/i.test(text)) return;
  await db.query(`INSERT INTO signals(business_id,kind,evidence,encrypted_evidence,source_url,published_at,verified,invited_channel,evidence_type,confidence,requested_service)
    VALUES($1,'inbound_inquiry','Inbound inquiry (private message)',$2,$3,COALESCE($5::timestamptz,now()),true,$4,'inbound_inquiry',1,'Review inquiry') ON CONFLICT DO NOTHING`,
    [businessId,seal(text.slice(0,3000),c.ENCRYPTION_KEY),`${c.APP_URL}/?page=${channel === "email" ? "Mail" : "WhatsApp"}&message=${messageId}`,channel,receivedAt]);
}
export function visibleSignal(signal: any,c: Config) {
  const { encrypted_evidence, ...safe } = signal;
  return { ...safe, evidence: encrypted_evidence ? unseal(encrypted_evidence,c.ENCRYPTION_KEY) : signal.evidence };
}
export function evidenceApi(app: FastifyInstance,db: Database,c: Config) {
  app.post("/api/leads/:id/evidence-discovery",async req => {
    const businessId = z.string().uuid().parse((req.params as any).id);
    await enqueue(db,"evidence",{businessId},`evidence:${businessId}:${Date.now()}`);
    return {ok:true};
  });
  app.patch("/api/evidence/:id",async req => {
    const id = z.string().uuid().parse((req.params as any).id);
    const input = z.object({reviewStatus:z.enum(["accepted","rejected","pending"])}).strict().parse(req.body);
    const row = (await db.query("UPDATE signals SET review_status=$2,reviewed_at=now() WHERE id=$1 RETURNING *",[id,input.reviewStatus])).rows[0];
    if (!row) throw Object.assign(new Error("Evidence not found"),{statusCode:404});
    await activity(db,"evidence","Owner reviewed source evidence",row.business_id,{reviewStatus:input.reviewStatus});
    return visibleSignal(row,c);
  });
}
