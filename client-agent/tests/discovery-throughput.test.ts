import { before, after, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { testDb, reset, testConfig, fixtureLead } from "./helpers.js";
import type { Database } from "../src/db.js";
import { settingsSchema } from "../src/config.js";
import { ingest } from "../src/leads.js";
import { contactRows, finderDiscovery } from "../src/email-finder.js";
import { addressHash } from "../src/security.js";
import { qualify, analyzeOpportunity } from "../src/intelligence.js";
import { discoverContacts } from "../src/contact-pipeline.js";
import { DeferredJob } from "../src/ai.js";
import { claim, enqueue } from "../src/queue.js";
let db: Database;
before(async () => { db = await testDb(); });
after(async () => { await db.close(); });
beforeEach(async () => { await reset(db); });

test("contact listing batches eligibility queries while preserving revocation and suppression", async () => {
  const s = settingsSchema.parse({ countryPolicies: { "United States": { enabled: true, basis: "explicit_opt_in", reviewNote: "Fixture reviewed country policy" } } });
  await db.query("UPDATE settings SET value=$1", [JSON.stringify(s)]);
  const { id } = await ingest(db, { ...fixtureLead, contacts: [] });
  const ids: string[] = [];
  for (let i=0;i<20;i++) {
    const row = (await db.query("INSERT INTO contacts(business_id,channel,address,source_url,public_business,validation,validated_at) VALUES($1,'email',$2,$3,true,$4,now()) RETURNING id", [id,`info${i}@fixture.example`,fixtureLead.sourceUrl,JSON.stringify({ syntax:true,domainValid:true,mxStatus:"mx_present" })])).rows[0];
    ids.push(row.id);
  }
  await db.query("INSERT INTO consent(contact_id,basis,evidence,evidence_url) SELECT id,'explicit_opt_in','Fixture consent evidence',source_url FROM contacts");
  await db.query("INSERT INTO consent(contact_id,basis,evidence,evidence_url,recorded_at) VALUES($1,'revoked','Fixture opt-out',$2,now()+interval '1 second')",[ids[0],fixtureLead.sourceUrl]);
  await db.query("INSERT INTO suppressions(address_hash,reason) VALUES($1,'Fixture suppression')",[addressHash("info1@fixture.example",testConfig.ENCRYPTION_KEY)]);
  let queries=0;
  const measured: Database = {...db,query:async(sql,args)=>{queries++;return db.query(sql,args);}};
  const rows=await contactRows(measured,testConfig,{channel:"email"});
  assert.equal(rows.length,20);
  assert.equal(rows.filter(r=>r.eligibility==="eligible").length,18);
  assert.ok(queries<=4,`Expected bounded queries, got ${queries}`);
  assert.match(rows.find(r=>r.id===ids[0])!.eligibilityReason,/No current documented/);
  assert.match(rows.find(r=>r.id===ids[1])!.eligibilityReason,/suppressed/);
});

test("deterministic qualification persists before separately queued Groq analysis", async () => {
  const {id}=await ingest(db,fixtureLead);
  const s=settingsSchema.parse({paused:false,minScore:70,dailyAiBudget:0});
  await db.query("UPDATE settings SET value=$1",[JSON.stringify(s)]);
  const findings=[1,2,3].map(i=>({id:`finding-${i}`,summary:"Fixture verified finding",evidence:"Fixture HTML evidence",url:fixtureLead.website,verified:true,service:"Website development"}));
  await db.query("INSERT INTO audits(business_id,source_url,findings) VALUES($1,$2,$3)",[id,fixtureLead.sourceUrl,JSON.stringify(findings)]);
  await db.query("INSERT INTO signals(business_id,kind,evidence,source_url,published_at,verified) VALUES($1,'developer_request','Fixture explicit request',$2,now(),true)",[id,fixtureLead.sourceUrl]);
  const c={...testConfig,integrations:{GROQ_API_KEY:"fixture-key"}};
  let calls=0;const original=globalThis.fetch;
  globalThis.fetch=async()=>{calls++;throw new Error("AI should be deferred before any request");};
  try {
    await qualify(db,c,s,id!);
    const lead=(await db.query("SELECT score,stage,opportunity FROM businesses WHERE id=$1",[id])).rows[0];
    assert.equal(lead.stage,"Qualified");assert.ok(lead.score>=70);assert.equal(calls,0);
    const job=(await db.query("SELECT payload FROM jobs WHERE kind='analyze-opportunity'")).rows[0];
    await assert.rejects(analyzeOpportunity(db,c,s,id!,job.payload.revision),DeferredJob);
    assert.equal((await db.query("SELECT stage FROM businesses WHERE id=$1",[id])).rows[0].stage,"Qualified");
    assert.equal(calls,0);
  } finally {globalThis.fetch=original;}
});

test("exhausted crawl allowance retains one deferred job instead of generating retries",async()=>{
  const {id}=await ingest(db,{...fixtureLead,contacts:[]});
  const s=settingsSchema.parse({paused:false,finder:{paused:false,dailyPages:0}});
  await assert.rejects(discoverContacts(db,testConfig,s,id!),DeferredJob);
  assert.equal((await db.query("SELECT count(*)::int n FROM jobs WHERE kind='find-email'")).rows[0].n,1);
  assert.equal((await db.query("SELECT state FROM contact_scrapes WHERE business_id=$1",[id])).rows[0].state,"deferred");
});

test("scheduled discovery does not duplicate contact work already in the queue",async()=>{
  await ingest(db,{...fixtureLead,contacts:[]});
  const s=settingsSchema.parse({paused:false,finder:{paused:false,searxngEnabled:false}});
  await finderDiscovery(db,testConfig,s);
  assert.equal((await db.query("SELECT count(*)::int n FROM jobs WHERE kind='find-email'")).rows[0].n,1);
});
test("fast deterministic scoring is not held behind slow website crawls",async()=>{
  const {id}=await ingest(db,fixtureLead);
  await enqueue(db,"qualify",{businessId:id},"fixture-fast-qualification");
  assert.equal((await claim(db,"fixture-worker"))?.kind,"qualify");
});
