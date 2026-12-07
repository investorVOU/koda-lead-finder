import {before,after,beforeEach,test} from "node:test";
import assert from "node:assert/strict";
import {testDb,reset,testConfig,fixtureLead,fixtureProfile} from "./helpers.js";
import type{Database}from"../src/db.js";
import{settings}from"../src/db.js";
import{runtimeConfig}from"../src/runtime-config.js";
import{saveIntegration,testIntegration,integrationList}from"../src/integrations.js";
import{senderIdentity,mailbox,checkProviderSender,replyMonitoring}from"../src/email-identity.js";
import{seal,unseal,hash}from"../src/security.js";
import{ingest}from"../src/leads.js";
import{buildApp}from"../src/app.js";
let db:Database;
before(async()=>{db=await testDb();});after(async()=>{await db.close();});
beforeEach(async()=>{await reset(db);await db.query("TRUNCATE integration_configs,operator_destinations,operator_challenges");});
const base={...testConfig,integrations:{RESEND_API_KEY:"fixture-resend",EMAIL_FROM:"Owner <owner@resend-fixture.example>",EMAIL_REPLY_TO:"reply@resend-fixture.example"}};
const gmail={GMAIL_CLIENT_ID:"fixture-client",GMAIL_CLIENT_SECRET:"fixture-secret",GMAIL_REFRESH_TOKEN:"fixture-refresh",GMAIL_FROM:"owner@gmail.com",GMAIL_REPLY_TO:"owner@gmail.com"};
test("provider switching preserves Resend legacy identity, Gmail credentials and isolated sender settings",async()=>{
 await runtimeConfig(db,base);
 await saveIntegration(db,base,"gmail",{enabled:true,revision:0,values:gmail});
 assert.equal(senderIdentity(await runtimeConfig(db,base),"resend").address,"owner@resend-fixture.example");
 const selected=await runtimeConfig(db,base,"gmail");assert.equal(selected.integrations.EMAIL_FROM,"owner@gmail.com");
 const s=await settings(db);s.emailProvider="gmail";await db.query("UPDATE settings SET value=$1",[JSON.stringify(s)]);
 assert.equal((await runtimeConfig(db,base)).integrations.EMAIL_FROM,"owner@gmail.com");
 assert.equal((await runtimeConfig(db,base,"resend")).integrations.EMAIL_REPLY_TO,"reply@resend-fixture.example");
 const encrypted=(await db.query("SELECT encrypted_values FROM integration_configs WHERE id='gmail'")).rows[0].encrypted_values;
 assert.equal(JSON.parse(unseal(encrypted,base.ENCRYPTION_KEY)).GMAIL_REFRESH_TOKEN,gmail.GMAIL_REFRESH_TOKEN);
 assert.ok(!JSON.stringify(await integrationList(db,base)).includes("fixture-secret"));
});
test("an unconfigured provider cannot borrow another provider's global From",async()=>{
 await runtimeConfig(db,base);
 const smtp=await runtimeConfig(db,base,"smtp");
 assert.equal(smtp.integrations.EMAIL_FROM,undefined);assert.throws(()=>senderIdentity(smtp,"smtp"));
});
test("legacy encrypted sender fields resolve in their own provider without rewriting credentials",async()=>{
 await db.query("INSERT INTO integration_configs(id,enabled,encrypted_values) VALUES('brevo',true,$1)",[seal(JSON.stringify({BREVO_API_KEY:"private-brevo",EMAIL_FROM:"owner@brevo-fixture.example",EMAIL_REPLY_TO:"reply@brevo-fixture.example"}),base.ENCRYPTION_KEY)]);
 assert.equal((await runtimeConfig(db,base,"brevo")).integrations.EMAIL_FROM,"owner@brevo-fixture.example");
 assert.equal((await runtimeConfig(db,base,"resend")).integrations.EMAIL_FROM,base.integrations.EMAIL_FROM);
});
test("sender syntax rejects header injection, multiple addresses and display names in Reply-To",()=>{
 assert.equal(mailbox("Owner <OWNER@example.org>",true),"owner@example.org");
 for(const value of ["a@example.org,b@example.org","owner@example.org\r\nBcc: evil@example.org","Owner <owner@example.org>"])assert.throws(()=>mailbox(value));
});
test("Gmail validates account or accepted Send As alias, not an arbitrary From",async()=>{
 const original=globalThis.fetch;let accepted=true;
 globalThis.fetch=async url=>new Response(JSON.stringify(String(url).endsWith('/profile')?{emailAddress:"owner@gmail.com"}:{sendAs:[{sendAsEmail:"alias@example.org",verificationStatus:accepted?"accepted":"pending"}]}));
 const c={...base,integrations:{GMAIL_FROM:"alias@example.org",GMAIL_REPLY_TO:"owner@gmail.com"}};
 try{await checkProviderSender(c,"gmail","fixture-access");accepted=false;await assert.rejects(checkProviderSender(c,"gmail","fixture-access"),/accepted Send As alias/);}finally{globalThis.fetch=original;}
});
test("Resend send-only connection checks do not break existing authorized submissions",async()=>{
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response('{}',{status:403});
 try{assert.match((await checkProviderSender(await runtimeConfig(db,base),"resend")).detail,/send-only key/);}finally{globalThis.fetch=original;}
});
test("automatic reply monitoring requires the correct connected mailbox",async()=>{
 const c=await runtimeConfig(db,base);c.integrations.RESEND_REPLY_MONITOR="gmail";c.integrations.GMAIL_REFRESH_TOKEN="fixture";
 const s=await settings(db);
 await db.query("INSERT INTO cursors(key,value) VALUES('gmail-mailbox',$1)",[JSON.stringify({mailboxHash:hash("wrong@example.org"),at:new Date().toISOString()})]);
 assert.equal((await replyMonitoring(db,c,s)).ready,false);
 await db.query("UPDATE cursors SET value=$1 WHERE key='gmail-mailbox'",[JSON.stringify({mailboxHash:hash("reply@resend-fixture.example"),at:new Date().toISOString()})]);
 assert.equal((await replyMonitoring(db,c,s)).ready,true);
});
test("inactive provider connection tests use that provider's From and do not switch active email",async()=>{
 await saveIntegration(db,base,"brevo",{enabled:true,revision:0,values:{BREVO_API_KEY:"private-brevo",BREVO_FROM:"owner@brevo-fixture.example",BREVO_REPLY_TO:"reply@brevo-fixture.example"}});
 const original=globalThis.fetch;globalThis.fetch=async()=>new Response(JSON.stringify({senders:[{email:"owner@brevo-fixture.example",active:true}]}));
 try{assert.equal((await testIntegration(db,base,"brevo")).ok,true);assert.equal((await settings(db)).emailProvider,"resend");}finally{globalThis.fetch=original;}
});
test("business sending progress is private and exposes evidence and real blockers",async()=>{
 const{id}=await ingest(db,fixtureLead);await db.query("UPDATE profile SET value=$1",[JSON.stringify(fixtureProfile)]);
 const app=await buildApp(db,base,false);
 try{assert.equal((await app.inject(`/api/leads/${id}/communication`)).statusCode,401);
 const login=await app.inject({method:"POST",url:"/api/login",headers:{origin:base.APP_URL},payload:{password:"fixture-owner-password"}});
 const response=await app.inject({url:`/api/leads/${id}/communication`,headers:{cookie:login.cookies.map(c=>`${c.name}=${c.value}`).join("; ")}});
 assert.equal(response.statusCode,200);assert.ok(response.json().gates.some((g:any)=>!g.passed));assert.match(response.json().text,/FIXTURE/);assert.equal((await db.query("SELECT count(*)::int n FROM messages")).rows[0].n,0);
 }finally{await app.close();}
});
