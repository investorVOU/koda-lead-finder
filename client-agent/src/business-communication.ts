import type {FastifyInstance} from "fastify";
import {z} from "zod";
import type {Config} from "./config.js";
import {settings,profile,type Database} from "./db.js";
import {getLead} from "./leads.js";
import {contactPolicy,eligible} from "./compliance.js";
import {initialText} from "./outreach.js";
import {senderIdentity,senderApproval,replyMonitoring} from "./email-identity.js";
import {providerStatus} from "./providers.js";
import {unseal} from "./security.js";
export function businessCommunicationApi(app:FastifyInstance,db:Database,c:Config){
 app.get("/api/leads/:id/communication",async(req)=>{
  const id=z.string().uuid().parse((req.params as any).id);
  const lead=await getLead(db,id);if(!lead)throw Object.assign(new Error("Business not found"),{statusCode:404});
  const messages=(await db.query("SELECT * FROM messages WHERE business_id=$1 ORDER BY created_at DESC LIMIT 100",[id])).rows;
  const s=await settings(db),p=await profile(db);
  const finding=lead.audits.flatMap((a:any)=>a.findings??[]).find((f:any)=>f.verified&&f.id!=="audit-unavailable");
  const latest=messages.find((m:any)=>m.direction==="outbound"&&m.channel==="email"&&!["cancelled","failed"].includes(m.status));
  const text=latest?unseal(latest.body,c.ENCRYPTION_KEY):finding&&p.name&&p.bio?initialText(lead,p,finding,finding.service,s):`Hello ${lead.name} team,\n\nI found your business through ${lead.source_url}. Are you currently considering a website or software project? I would be happy to learn about your requirements.\n\n${p.name}\n${p.businessName}\n\nIf this is not relevant, please let me know and I will not follow up.`;
  const subject=latest?.subject||`Website and software enquiry for ${lead.name}`;
  const contacts=[];
  for(const ct of lead.contacts){if(!["email","whatsapp","phone"].includes(ct.channel))continue;contacts.push({id:ct.id,channel:ct.channel,address:ct.address,sourceUrl:ct.source_url,validation:ct.validation,eligibility:await contactPolicy(db,c,s,lead,ct)});}
  const jobs=(await db.query("SELECT id,kind,state,attempts,run_at,created_at,last_error FROM jobs WHERE payload->>'businessId'=$1 OR payload->>'messageId' IN(SELECT id::text FROM messages WHERE business_id=$1::uuid) ORDER BY created_at DESC LIMIT 50",[id])).rows;
  let identityConfigured=true;try{senderIdentity(c,s.emailProvider);}catch{identityConfigured=false;}
  const monitoring=await replyMonitoring(db,c,s);
  const gates=[
   {name:"Agent running",passed:!s.paused&&!s.operation.emergencyStop,detail:s.operation.emergencyStop?"Emergency stop is active":s.paused?"Agent is paused":"Research and processing are enabled"},
   {name:"Live outbound",passed:c.OUTBOUND_ENABLED==="true"&&c.DRY_RUN!=="true"&&s.activated&&s.mode==="autonomous",detail:`Mode: ${s.mode}; dry run: ${c.DRY_RUN}; activated: ${s.activated}`},
   {name:"Qualification",passed:lead.score>=s.minScore,detail:`Score ${lead.score}; required ${s.minScore}; stage ${lead.stage}`},
   {name:"Provider",passed:providerStatus(c,s)[s.emailProvider]&&identityConfigured,detail:`Selected provider: ${s.emailProvider}; its own From and Reply-To are ${identityConfigured?"configured":"incomplete"}`},
   {name:"Sender authorization",passed:senderApproval(c,s),detail:"The selected provider must authorize its configured From identity"},
   {name:"Reply monitoring",passed:monitoring.ready,detail:monitoring.detail},
   {name:"Human takeover",passed:!lead.takeover,detail:lead.takeover?"Human takeover is active":"The agent may process eligible messages"},
   {name:"Email contact eligibility",passed:contacts.some(ct=>ct.channel==="email"&&ct.eligibility.allowed),detail:contacts.filter(ct=>ct.channel==="email").map(ct=>`${ct.address}: ${ct.eligibility.reason}`).join("; ")||"No public business email has been extracted yet"},
  ];
  if(latest){const contact=lead.contacts.find((ct:any)=>ct.id===latest.contact_id);if(contact){const decision=await eligible(db,c,s,p,lead,contact,latest,text);gates.push({name:"Current sending eligibility",passed:decision.allowed,detail:decision.reason});}}
  const budgets=(await db.query("SELECT kind,amount FROM budgets WHERE day=CURRENT_DATE AND kind IN ('outreach','ai','api','finder_pages','audits')")).rows;
  return {subject,text,contacts,gates,jobs,budgets,messages:messages.map(m=>({id:m.id,channel:m.channel,direction:m.direction,kind:m.kind,status:m.status,provider:m.provider,blockedReason:m.blocked_reason,createdAt:m.created_at,sentAt:m.sent_at})),research:{discoveredAt:lead.discovered_at,source:lead.source_url,scraping:lead.scraping,audits:lead.audits.length,analysis:lead.opportunity?.analysisStatus??"not started"},summary:messages.some(m=>m.status==="uncertain")?"An ambiguous provider submission requires manual review; it will not be automatically retried.":messages.some(m=>m.status==="sent")?"A message has been accepted by a provider; review delivery and reply history below.":gates.some(g=>!g.passed)?"Sending is blocked by the checks below.":"Checks pass; inspect message preparation, queue jobs and provider capacity below. These checks do not prove delivery."};
 });
}
