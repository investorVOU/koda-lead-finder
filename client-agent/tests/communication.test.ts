import {before,after,beforeEach,test} from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {testDb,reset,testConfig,fixtureLead,fixtureProfile} from "./helpers.js";
import {type Database,settings,profile,provisionRuntimeRole} from "../src/db.js";
import {buildApp} from "../src/app.js";
import {saveConfiguration} from "../src/persistence.js";
import {saveMessage,messageDecision} from "../src/communication.js";
import {ingest,getLead} from "../src/leads.js";
import {runtimeConfig} from "../src/runtime-config.js";
import {saveIntegration,integrationList} from "../src/integrations.js";
import {discoverSignals,storeSignals} from "../src/evidence.js";
import {deliver,dueFollowups} from "../src/outreach.js";
import {receive,processEvent,gmailText} from "../src/inbox.js";
import {addressHash,seal,unseal} from "../src/security.js";
let db:Database;
before(async()=>{db=await testDb();});
after(async()=>{await db.close();});
beforeEach(async()=>{await reset(db);await db.query("TRUNCATE form_drafts,message_templates,integration_configs,operator_challenges,operator_destinations");});
const c={...testConfig,OUTBOUND_ENABLED:"true" as const,DRY_RUN:"false" as const,integrations:{RESEND_API_KEY:"fixture",RESEND_FROM:"owner@fixture.example",RESEND_REPLY_TO:"owner@fixture.example",RESEND_SENDER_VERIFIED:"true",RESEND_REPLY_MONITOR:"manual",GMAIL_CLIENT_ID:"fixture",GMAIL_CLIENT_SECRET:"fixture",GMAIL_REFRESH_TOKEN:"fixture",GMAIL_FROM:"gmail@fixture.example",GMAIL_REPLY_TO:"gmail@fixture.example",GMAIL_SENDER_VERIFIED:"true",GMAIL_REPLY_MONITOR:"manual"}};
async function ready(channel="email"){
 const result=await ingest(db,{...fixtureLead,...(channel==="whatsapp"?{contacts:[{channel:"whatsapp",address:"+2348012345678",sourceUrl:fixtureLead.sourceUrl,publicBusiness:true}]}:{})});
 const lead=await getLead(db,result.id!);const ct=lead!.contacts[0];
 await db.query("UPDATE contacts SET validation=$2,validated_at=now(),last_inbound_at=now() WHERE id=$1",[ct.id,JSON.stringify({syntax:true,domainValid:true,mxStatus:"mx_present"})]);
 const s=await settings(db);s.mode="research";s.paused=false;s.activated=true;s.senderVerified=true;s.monitoredMailbox=true;s.businessHours={start:0,end:24,weekdays:[0,1,2,3,4,5,6]};s.countryPolicies={"United States":{enabled:true,basis:"explicit_opt_in",reviewNote:"Fixture jurisdiction reviewed by owner"}};
 await db.query("UPDATE settings SET value=$1",[JSON.stringify(s)]);await db.query("UPDATE profile SET value=$1",[JSON.stringify(fixtureProfile)]);
 return {lead:lead!,ct,input:{id:randomUUID(),businessId:lead!.id,contactId:ct.id,channel,provider:"gmail",mode:"review",subject:"Fixture research discussion",body:"Fixture evidence-based message. Reply to opt out.",revision:0}};
}
async function session(config=c){const app=await buildApp(db,config,false);const login=await app.inject({method:"POST",url:"/api/login",headers:{origin:config.APP_URL},payload:{password:"fixture-owner-password"}});assert.equal(login.statusCode,200);return {app,headers:{cookie:login.cookies.map(x=>`${x.name}=${x.value}`).join("; "),origin:config.APP_URL,"x-csrf-token":login.json().csrf}};}
test("partial configuration writes survive fresh retrieval without default resets or lost sibling values",async()=>{
 await saveConfiguration(db,"profile",{name:"Saved developer",bio:"Saved biography",portfolio:[{title:"Real project",url:"https://fixture.example",description:"Documented work"}]});
 await saveConfiguration(db,"profile",{availability:"Weekdays"});assert.equal((await profile(db)).bio,"Saved biography");
 await saveConfiguration(db,"settings",{countryPolicies:{Nigeria:{enabled:false,basis:"explicit_opt_in",reviewNote:"Owner review of the jurisdiction"}},timezones:{Nigeria:"Africa/Lagos"},finder:{keywords:["website proposals"]},weights:{need:30,intent:25,fit:15,activity:5,value:5,contact:10,confidence:10}});
 await Promise.all([saveConfiguration(db,"settings",{finder:{scheduled:false}}),saveConfiguration(db,"settings",{timezones:{Canada:"America/Toronto"}})]);
 const s=await settings(db);assert.deepEqual(s.finder.keywords,["website proposals"]);assert.equal(s.finder.scheduled,false);assert.equal(s.timezones.Nigeria,"Africa/Lagos");assert.equal(s.timezones.Canada,"America/Toronto");
 const {app,headers}=await session();const state=(await app.inject({url:"/api/state",headers})).json();assert.equal(state.profile.name,"Saved developer");assert.equal(state.settings.countryPolicies.Nigeria.reviewNote,"Owner review of the jurisdiction");await app.close();
 const reopened=await session();assert.equal((await reopened.app.inject({url:"/api/state",headers:reopened.headers})).json().profile.portfolio.length,1);await reopened.app.close();
});
test("configuration rejects invalid patches and preserves operational activation controls",async()=>{
 const before=await settings(db);await assert.rejects(()=>saveConfiguration(db,"settings",{operation:{dryRun:false}}));await assert.rejects(()=>saveConfiguration(db,"settings",{activated:true}));await assert.rejects(()=>saveConfiguration(db,"settings",{timezones:{Nigeria:"Invalid/Zone"}}));assert.deepEqual(await settings(db),before);
});
test("concurrent edits to the same configuration field require review while siblings remain intact",async()=>{
 await saveConfiguration(db,"profile",{bio:"First saved biography",name:"Preserved developer"});
 await saveConfiguration(db,"profile",{bio:"New biography",_expected:{bio:"First saved biography"}});
 await assert.rejects(()=>saveConfiguration(db,"profile",{bio:"Stale biography",_expected:{bio:"First saved biography"}}),/another window/);
 assert.equal((await profile(db)).bio,"New biography");assert.equal((await profile(db)).name,"Preserved developer");
});
test("runtime provisioning preserves unchanged policies instead of taking destructive policy locks",async()=>{
 const commands:string[]=[];const role="client_agent_fixture";
 const query:Database["query"]=async<T=any>(sql:string,args?:any[])=>{
   commands.push(sql);let rows:any[]=[];
   if(sql.includes("FROM pg_roles"))rows=[{rolsuper:false,rolbypassrls:false,rolcreatedb:false,rolcreaterole:false,rolreplication:false,rolinherit:false}];
   if(sql.includes("FROM pg_tables"))rows=[{tablename:"existing_table"},{tablename:"new_table"}];
   if(sql.includes("FROM pg_policies")&&args?.[0]==="existing_table")rows=[{roles:[role],qual:"true",with_check:"true"}];
   return {rows:rows as T[]};
 };
 const fixture:Database={query,transaction:async work=>work({query}),close:async()=>{}};
 await provisionRuntimeRole(fixture,role,"fixture-password-at-least-24-characters");assert.ok(!commands.some(sql=>sql.includes("DROP POLICY")));assert.ok(!commands.some(sql=>sql.includes("CREATE POLICY")&&sql.includes("existing_table")));assert.ok(commands.some(sql=>sql.includes("CREATE POLICY")&&sql.includes("new_table")));
});
test("partial pricing profile updates retain saved services, countries and communication rules",async()=>{
 const {app,headers}=await session();const profiles=(await app.inject({url:"/api/pricing-profiles",headers})).json();const original=profiles[0];const r=await app.inject({method:"PUT",url:`/api/pricing-profiles/${original.id}`,headers,payload:{name:"Updated regional name"}});assert.equal(r.statusCode,200,r.body);assert.deepEqual(r.json().services,original.services);assert.deepEqual(r.json().countries,original.countries);assert.deepEqual(r.json().communication,original.communication);await app.close();
});
test("integration hydration returns non-secret values and sources while blank credentials preserve encrypted secrets",async()=>{
 const base={...testConfig,integrations:{SMTP_HOST:"smtp.fixture.example",SMTP_PORT:"465"}};
 await saveIntegration(db,base,"smtp",{enabled:false,revision:0,values:{SMTP_HOST:"saved.fixture.example",SMTP_PASSWORD:"private-password",SMTP_FROM:"owner@fixture.example",SMTP_REPLY_TO:"owner@fixture.example"}});
 await saveIntegration(db,base,"smtp",{enabled:false,revision:1,values:{SMTP_PASSWORD:"",SMTP_PORT:"587"}});
 const item=(await integrationList(db,base)).find(i=>i.id==="smtp")!;
 assert.equal(item.fields.find(f=>f.key==="SMTP_HOST")!.value,"saved.fixture.example");assert.equal(item.fields.find(f=>f.key==="SMTP_HOST")!.source,"database");assert.equal(item.fields.find(f=>f.key==="SMTP_PASSWORD")!.configured,true);assert.ok(!JSON.stringify(item).includes("private-password"));
 const encrypted=(await db.query("SELECT encrypted_values FROM integration_configs WHERE id='smtp'")).rows[0].encrypted_values;assert.ok(!encrypted.includes("private-password"));assert.equal(JSON.parse(unseal(encrypted,testConfig.ENCRYPTION_KEY)).SMTP_PASSWORD,"private-password");
});
test("mail drafts, attachments and templates survive logout and a fresh application instance",async()=>{
 const {input}=await ready();const {app,headers}=await session();const draft={...input,attachments:[{name:"brief.txt",type:"text/plain",content:Buffer.from("Project brief").toString("base64")}]};
 const response=await app.inject({method:"PUT",url:`/api/communication/drafts/${input.id}`,headers,payload:draft});assert.equal(response.statusCode,200,response.body);
 assert.equal((await app.inject({method:"PUT",url:`/api/communication/templates/${randomUUID()}`,headers,payload:{name:"Saved research template",channel:"email",subject:input.subject,body:input.body}})).statusCode,200);
 const stored=(await db.query("SELECT * FROM messages WHERE id=$1",[input.id])).rows[0];assert.ok(!stored.body.includes(input.body));assert.ok(!stored.encrypted_attachments.includes("Project brief"));
 await app.inject({method:"POST",url:"/api/logout",headers,payload:{}});await app.close();const next=await session();
 const retrieved=(await next.app.inject({url:"/api/communication?channel=email&folder=drafts",headers:next.headers})).json();assert.equal(retrieved.messages[0].body,input.body);assert.equal(retrieved.messages[0].attachments[0].name,"brief.txt");assert.equal((await next.app.inject({url:"/api/communication/templates",headers:next.headers})).json()[0].name,"Saved research template");await next.app.close();
});
test("stale draft updates fail rather than overwriting a newer saved message",async()=>{
 const {input}=await ready();await saveMessage(db,c,input);await saveMessage(db,c,{...input,body:"Edited message",revision:0});await assert.rejects(()=>saveMessage(db,c,{...input,body:"Stale message",revision:0}),/changed/);assert.equal(unseal((await db.query("SELECT body FROM messages WHERE id=$1",[input.id])).rows[0].body,c.ENCRYPTION_KEY),"Edited message");
});
test("editing a saved reply draft preserves its provider thread and reply identifiers",async()=>{
 const {input,ct}=await ready();const incoming=await receive(db,c,{provider:"gmail",id:"thread-fixture",channel:"email",from:ct.address,text:"Please tell me more",subject:"Project",threadId:"thread-123",messageId:"<incoming@fixture.example>"});const reply={...input,replyToId:incoming!,subject:"Re: Project"};await saveMessage(db,c,reply);await saveMessage(db,c,{...input,subject:"Re: Project",body:"Edited reply after refresh",revision:0});const m=(await db.query("SELECT * FROM messages WHERE id=$1",[input.id])).rows[0];assert.equal(m.thread_id,"thread-123");assert.equal(m.in_reply_to,"<incoming@fixture.example>");assert.equal(m.kind,`reply:${incoming}`);
});
test("manual compose needs no consent records, appends opt-out and prevents duplicate delivery",async()=>{
 const {ct,input}=await ready();await saveMessage(db,c,{...input,mode:"manual"});const {app,headers}=await session();
 await db.query("DELETE FROM consent WHERE contact_id=$1",[ct.id]);
 const result=await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/open`,headers,payload:{target:"gmail"}});assert.equal(result.statusCode,200,result.body);const url=new URL(result.json().url);assert.equal(url.searchParams.get("to"),ct.address);assert.ok(url.searchParams.get("body")!.includes("No further contact:"));
 const row=(await db.query("SELECT * FROM messages WHERE id=$1",[input.id])).rows[0];assert.equal(row.status,"draft");assert.ok(row.external_opened_at);assert.equal(row.sent_at,null);
 assert.equal((await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/open`,headers,payload:{target:"default"}})).statusCode,409);
 await saveMessage(db,c,{...input,id:randomUUID(),mode:"manual"});const second=(await db.query("SELECT * FROM messages WHERE id<>$1",[input.id])).rows[0];assert.equal((await messageDecision(db,await runtimeConfig(db,c,"gmail"),second,true)).allowed,false);
 await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/outcome`,headers,payload:{outcome:"sent_manually"}});assert.equal((await db.query("SELECT delivery_status FROM messages WHERE id=$1",[input.id])).rows[0].delivery_status,"owner_reported");await app.close();
});
test("review sending is independent of agent mode and pins provider identity across switches",async()=>{
 const {input}=await ready();await saveMessage(db,c,input);const {app,headers}=await session();
 const response=await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/send`,headers,payload:{}});assert.equal(response.statusCode,200,response.body);
 assert.equal((await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/send`,headers,payload:{}})).statusCode,409);
 await saveConfiguration(db,"settings",{emailProvider:"resend"});let calls=0;
 await deliver(db,c,input.id,{email:async(config,s,envelope)=>{calls++;assert.equal(s.emailProvider,"gmail");assert.equal(config.integrations.EMAIL_FROM,"gmail@fixture.example");assert.equal(envelope.subject,input.subject);return {id:"fixture-provider-acceptance"};},whatsapp:async()=>{throw new Error("Wrong channel");}});
 await deliver(db,c,input.id,{email:async()=>{throw new Error("Must not resend");},whatsapp:async()=>{throw new Error("Wrong channel");}});assert.equal(calls,1);assert.equal((await db.query("SELECT status FROM messages WHERE id=$1",[input.id])).rows[0].status,"sent");await app.close();
});
test("CC and BCC require validation and suppression checks, without consent evidence",async()=>{
 const {input,lead}=await ready();
 await db.query("DELETE FROM consent");
 await db.query("INSERT INTO contacts(business_id,channel,address,source_url,validation,validated_at) VALUES($1,'email','cc@fixture.example','https://fixture.example',$2,now())",[lead.id,JSON.stringify({syntax:true,domainValid:true,mxStatus:"mx_present"})]);
 await saveMessage(db,c,{...input,cc:["cc@fixture.example"]});
 const m=(await db.query("SELECT * FROM messages WHERE id=$1",[input.id])).rows[0];
 const config=await runtimeConfig(db,c,"gmail");
 assert.equal((await messageDecision(db,config,m)).allowed,true);
 await db.query("INSERT INTO suppressions(address_hash,reason) VALUES($1,'CC opt-out')",[addressHash("cc@fixture.example",c.ENCRYPTION_KEY)]);
 const decision=await messageDecision(db,config,m);assert.equal(decision.allowed,false);assert.match(decision.reason,/CC\/BCC:.*suppressed/);
});
test("new CC recipients are recorded and queued for DNS validation without an evidence requirement",async()=>{
 const {input}=await ready();
 await saveMessage(db,c,{...input,cc:["new-cc@fixture.example"]});
 const ct=(await db.query("SELECT * FROM contacts WHERE address='new-cc@fixture.example'")).rows[0];
 assert.ok(ct);assert.equal(ct.public_business,false);
 assert.ok((await db.query("SELECT 1 FROM jobs WHERE kind='validate-email' AND payload->>'contactId'=$1",[ct.id])).rows.length);
 const m=(await db.query("SELECT * FROM messages WHERE id=$1",[input.id])).rows[0];
 assert.match((await messageDecision(db,await runtimeConfig(db,c,"gmail"),m)).reason,/CC\/BCC:.*MX records/);
});
test("scheduled messages remain queued until due and folders support read and archive",async()=>{
 const {input,ct}=await ready();await saveMessage(db,c,input);const {app,headers}=await session();const at=new Date(Date.now()+86400000).toISOString();assert.equal((await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/send`,headers,payload:{scheduledAt:at}})).statusCode,200);
 let called=false;await deliver(db,c,input.id,{email:async()=>{called=true;return {id:"invalid"};},whatsapp:async()=>{throw new Error("Wrong channel");}});assert.equal(called,false);
 assert.equal((await app.inject({url:"/api/communication?channel=email&folder=scheduled",headers})).json().messages.length,1);
 const incoming=await receive(db,c,{provider:"gmail",id:"fixture-inbound-folders",channel:"email",from:ct.address,text:"Thanks for the information",subject:"Re: Project"});
 assert.equal((await app.inject({url:"/api/communication?channel=email&folder=inbox",headers})).json().counts.unread,1);
 await app.inject({method:"PATCH",url:`/api/communication/messages/${incoming}`,headers,payload:{read:true,archived:true}});
 assert.equal((await app.inject({url:"/api/communication?channel=email&folder=inbox",headers})).json().counts.unread,0);assert.equal((await app.inject({url:"/api/communication?channel=email&folder=archived",headers})).json().messages.length,1);await app.close();
});
test("source evidence preserves exact text, dates and types without creating consent",async()=>{
 const {lead}=await ready();await db.query("DELETE FROM consent");
 const text="We are looking for a web developer. We need a mobile app developer; email proposals to team@fixture.example. We offer web development services.";
 const signals=discoverSignals(text,"https://fixture.example/request",new Date().toISOString());assert.equal(signals.length,2);assert.equal(signals[1].evidence,"We need a mobile app developer; email proposals to team@fixture.example.");assert.equal(signals[1].evidenceType,"invitation_to_respond");assert.equal(signals[1].invitedChannel,"email");
 await storeSignals(db,lead.id,signals);await storeSignals(db,lead.id,signals);assert.equal((await db.query("SELECT count(*)::int n FROM signals")).rows[0].n,2);assert.equal((await db.query("SELECT count(*)::int n FROM consent")).rows[0].n,0);
 assert.equal(discoverSignals("Public email: hello@fixture.example","https://fixture.example").length,0);assert.equal(discoverSignals("We are looking for a web developer.","https://fixture.example")[0].verified,false);assert.equal(discoverSignals("We are no longer looking for a web developer.","https://fixture.example").length,0);
 const {app,headers}=await session();const list=(await app.inject({url:"/api/leads?evidence=active",headers})).json();assert.equal(list.length,1);for(const {id} of (await db.query("SELECT id FROM signals")).rows)await app.inject({method:"PATCH",url:`/api/evidence/${id}`,headers,payload:{reviewStatus:"rejected"}});assert.equal((await app.inject({url:"/api/leads?evidence=active",headers})).json().length,0);await app.close();
});
test("new inbound inquiries use existing contacts and record encrypted supporting evidence without opt-in",async()=>{
 const raw={provider:"gmail",id:"new-inbound-request",channel:"email",from:"new-inquiry@fixture.example",text:"Can you help with a website redesign? I need a consultation.",subject:"Consultation request"};
 const id=await receive(db,c,raw);assert.ok(id);assert.equal(await receive(db,c,raw),null);assert.equal((await db.query("SELECT count(*)::int n FROM contacts")).rows[0].n,1);assert.equal((await db.query("SELECT count(*)::int n FROM consent")).rows[0].n,0);
 const signal=(await db.query("SELECT * FROM signals WHERE evidence_type='inbound_inquiry'")).rows[0];assert.ok(signal.encrypted_evidence);assert.equal(unseal(signal.encrypted_evidence,c.ENCRYPTION_KEY),raw.text);assert.ok(!signal.evidence.includes(raw.text));
});
test("incoming HTML-only email remains readable and multipart alternatives do not duplicate the message",()=>{
 const html={mimeType:"text/html",body:{data:Buffer.from("<head><style>hidden</style></head><p>We need a consultation.</p><script>do not display</script>").toString("base64url")}};
 assert.equal(gmailText(html),"We need a consultation.");
 assert.equal(gmailText({mimeType:"multipart/alternative",parts:[html,{mimeType:"text/plain",body:{data:Buffer.from("Plain consultation request").toString("base64url")}}]}),"Plain consultation request");
});
test("reply and opt-out cancel prepared follow-up messages immediately",async()=>{
 const {input,ct,lead}=await ready();await saveMessage(db,c,input);await db.query("UPDATE messages SET status='sent' WHERE id=$1",[input.id]);const f=await saveMessage(db,c,{...input,id:randomUUID()});await db.query("UPDATE messages SET kind='followup',status='queued' WHERE id=$1",[f.id]);await db.query("INSERT INTO followups(business_id,contact_id,initial_id,step,due_at,status,message_id) VALUES($1,$2,$3,1,now(),'prepared',$4)",[lead.id,ct.id,input.id,f.id]);
 await receive(db,c,{provider:"gmail",id:"opt-out-fixture",channel:"email",from:ct.address,text:"Please stop contacting me"});assert.equal((await db.query("SELECT status FROM followups")).rows[0].status,"cancelled");assert.equal((await db.query("SELECT status FROM messages WHERE id=$1",[f.id])).rows[0].status,"cancelled");assert.equal((await db.query("SELECT stage FROM businesses WHERE id=$1",[lead.id])).rows[0].stage,"Suppressed");
});
test("reviewed messages keep follow-ups in review even if the agent switches to autonomous",async()=>{
 const {input,ct,lead}=await ready();await saveMessage(db,c,input);await db.query("UPDATE messages SET status='sent' WHERE id=$1",[input.id]);await db.query("INSERT INTO followups(business_id,contact_id,initial_id,step,due_at) VALUES($1,$2,$3,1,now())",[lead.id,ct.id,input.id]);
 const s=await settings(db);s.mode="autonomous";await dueFollowups(db,c,s);const followup=(await db.query("SELECT * FROM messages WHERE kind='followup'")).rows[0];assert.equal(followup.status,"draft");assert.equal(followup.mode,"review");assert.equal(followup.provider,"gmail");
});
test("old WhatsApp replies retain their timestamp without blocking configured API sending",async()=>{
 const {input,ct}=await ready("whatsapp");await db.query("UPDATE contacts SET last_inbound_at=NULL WHERE id=$1",[ct.id]);await receive(db,c,{provider:"whatsapp",id:"old-whatsapp-reply",channel:"whatsapp",from:ct.address,text:"Thanks",receivedAt:new Date(Date.now()-48*3600000).toISOString()});await saveMessage(db,c,{...input,mode:"review"});
 const stored=(await db.query("SELECT last_inbound_at FROM contacts WHERE id=$1",[ct.id])).rows[0];assert.ok(new Date(stored.last_inbound_at).getTime()<Date.now()-47*3600000);
 const m=(await db.query("SELECT * FROM messages WHERE id=$1",[input.id])).rows[0];
 const configured={...c,integrations:{...c.integrations,WHATSAPP_ACCESS_TOKEN:"fixture",WHATSAPP_PHONE_NUMBER_ID:"fixture",META_APP_SECRET:"fixture",WHATSAPP_VERIFY_TOKEN:"fixture"}};
 assert.equal((await messageDecision(db,configured,m)).allowed,true);
});
test("WhatsApp manual works without Meta credentials and does not claim a send",async()=>{
 const {input}=await ready("whatsapp");const manual={...input,mode:"manual"};await saveMessage(db,testConfig,manual);const {app,headers}=await session(testConfig as typeof c);const r=await app.inject({method:"POST",url:`/api/communication/messages/${input.id}/open`,headers,payload:{target:"whatsapp"}});assert.equal(r.statusCode,200,r.body);assert.match(r.json().url,/^https:\/\/wa\.me\/2348012345678\?text=/);assert.equal((await db.query("SELECT outcome FROM manual_communications")).rows[0].outcome,"opened");await app.close();
});
test("delivery webhook status does not regress when older statuses arrive later",async()=>{
 const {input}=await ready("whatsapp");await saveMessage(db,c,{...input,mode:"manual"});await db.query("UPDATE messages SET provider='whatsapp',provider_id='wamid.fixture',status='sent' WHERE id=$1",[input.id]);
 const config={...c,integrations:{...c.integrations,WHATSAPP_PHONE_NUMBER_ID:"123"}};
 for(const [i,status]of ["read","delivered","sent"].entries()){const eventId=`event:${i}`;await db.query("INSERT INTO provider_events(id,provider,kind,payload) VALUES($1,'whatsapp','messages',$2)",[eventId,seal(JSON.stringify({entry:[{changes:[{value:{metadata:{phone_number_id:"123"},statuses:[{id:"wamid.fixture",status}]}}]}]}),c.ENCRYPTION_KEY)]);await processEvent(db,config,await settings(db),eventId);}
 assert.equal((await db.query("SELECT delivery_status FROM messages WHERE id=$1",[input.id])).rows[0].delivery_status,"read");
});
test("form drafts are revision checked, encrypted, hydrated and reject credential fields",async()=>{
 const {app,headers}=await session();const key="evidence:fixture";const url=`/api/form-drafts/${key}`;assert.equal((await app.inject({url,headers})).json().value,null);const value={basis:"reviewed_business_contact",evidence:"Exact source evidence",evidenceUrl:"https://fixture.example/request"};assert.equal((await app.inject({method:"PUT",url,headers,payload:{value,revision:0}})).statusCode,200);assert.deepEqual((await app.inject({url,headers})).json().value,value);await app.inject({method:"PUT",url,headers,payload:{value:{...value,evidence:"Updated evidence"},revision:0}});assert.equal((await app.inject({method:"PUT",url,headers,payload:{value,revision:0}})).statusCode,409);assert.equal((await app.inject({method:"PUT",url:"/api/form-drafts/reply:secret",headers,payload:{value:{password:"do not store"},revision:0}})).statusCode,400);assert.ok(!(await db.query("SELECT encrypted_value FROM form_drafts WHERE key=$1",[key])).rows[0].encrypted_value.includes("Exact source"));await app.close();
});
