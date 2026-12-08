// Runs only against an ephemeral fixture database. Never connects production providers.
import {chromium} from "playwright";
import assert from "node:assert/strict";
import {mkdir} from "node:fs/promises";
import {testDb,testConfig,fixtureLead,fixtureProfile} from "../tests/helpers.js";
import {buildApp} from "../src/app.js";
import {ingest,getLead} from "../src/leads.js";
import {saveIntegration} from "../src/integrations.js";
import {discoverSignals,storeSignals} from "../src/evidence.js";
const db=await testDb();
const config={...testConfig,APP_URL:"http://localhost:4392"};
const result=await ingest(db,fixtureLead);const lead=(await getLead(db,result.id!))!;
await storeSignals(db,lead.id,discoverSignals("We need a web developer; email proposals to info@fixture-business.example.",fixtureLead.sourceUrl,new Date().toISOString()));
await db.query("UPDATE profile SET value=$1",[JSON.stringify(fixtureProfile)]);
await saveIntegration(db,config,"smtp",{enabled:false,revision:0,values:{SMTP_HOST:"saved.fixture.example",SMTP_PASSWORD:"fixture-private-password",SMTP_FROM:"owner@fixture.example",SMTP_REPLY_TO:"owner@fixture.example"}});
const app=await buildApp(db,config,true);await app.listen({host:"127.0.0.1",port:4392});
const browser=await chromium.launch({channel:"chrome",headless:true});
try{
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors:string[]=[];page.on("pageerror",e=>errors.push(e.message));
 await page.goto(config.APP_URL);await page.getByLabel("Owner password").fill("fixture-owner-password");await page.getByRole("button",{name:/Open workspace/}).click();await page.getByRole("heading",{name:"Overview",exact:true}).waitFor();
 const navigate=async(name:string)=>{if(await page.getByRole("button",{name:"Open navigation",exact:true}).isVisible())await page.getByRole("button",{name:"Open navigation",exact:true}).click();await page.getByRole("navigation",{name:"Dashboard pages"}).getByRole("button",{name:name==="Mail"?/^(?:Mail|Business emails)$/:name,exact:true}).click();await page.getByRole("heading",{name,exact:true}).first().waitFor();};
 await navigate("Settings");const profileSaved=page.waitForResponse(r=>r.url().endsWith("/api/profile")&&r.request().method()==="PUT");await page.getByLabel("Professional biography",{exact:true}).fill("Fixture biography retained after refresh and navigation");assert.equal((await profileSaved).status(),200);
 const storedProfile=(await db.query("SELECT value FROM profile WHERE id=true")).rows[0].value;
 assert.equal(storedProfile.bio,"Fixture biography retained after refresh and navigation",`Profile status: ${await page.locator('.save-indicator').allTextContents()}`);
 await navigate("Mail");await page.reload();await navigate("Settings");assert.equal(await page.getByLabel("Professional biography",{exact:true}).inputValue(),"Fixture biography retained after refresh and navigation");
 await page.getByRole("button",{name:"Integrations",exact:true}).click();const smtp=page.locator("details.integration-card").filter({has:page.locator("summary strong",{hasText:"SMTP"})});await smtp.locator("summary").click();assert.equal(await smtp.locator('input[type="text"]').first().inputValue(),"saved.fixture.example");assert.equal(await smtp.locator('input[type="password"]').last().inputValue(),"");assert.ok(!(await page.content()).includes("fixture-private-password"));
 await navigate("Mail");await page.getByRole("button",{name:"Compose",exact:true}).click();const dialog=page.getByRole("dialog",{name:"Compose message"});await dialog.getByLabel("Business",{exact:true}).selectOption(lead.id);await dialog.getByLabel("Recipient",{exact:true}).selectOption(lead.contacts[0].id);
 await dialog.getByLabel("Subject",{exact:true}).fill("Fixture persisted workspace subject");await dialog.getByLabel("Editable message preview").fill("Fixture draft body preserved in PostgreSQL.");await dialog.getByRole("button",{name:"Save & close"}).click();await dialog.waitFor({state:"hidden"});
 await page.getByRole("button",{name:"drafts",exact:true}).click();await page.locator(".conversation-row").filter({hasText:"Fixture persisted workspace subject"}).click();await page.getByText("Fixture draft body preserved in PostgreSQL.",{exact:true}).waitFor();await page.reload();await page.getByRole("button",{name:"drafts",exact:true}).click();await page.locator(".conversation-row").filter({hasText:"Fixture persisted workspace subject"}).click();await page.getByText("Fixture draft body preserved in PostgreSQL.",{exact:true}).waitFor();
 await mkdir(".tmp",{recursive:true});await page.screenshot({path:".tmp/mail-desktop.png",fullPage:true});await page.emulateMedia({colorScheme:"dark"});assert.notEqual(await page.locator('.communication-workspace .panel').first().evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(255, 255, 255)");await page.screenshot({path:".tmp/mail-dark.png",fullPage:true});
 await navigate("Sales Pipeline");await page.getByRole("region",{name:"Sales pipeline stages"}).waitFor();await page.screenshot({path:".tmp/pipeline-dark.png",fullPage:true});await page.emulateMedia({colorScheme:"light"});await page.screenshot({path:".tmp/pipeline-desktop.png",fullPage:true});
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"Pipeline must scroll inside its board, not overflow the mobile page");assert.ok(await page.locator('.kanban').evaluate(el=>el.scrollWidth>el.clientWidth),"Pipeline stages remain horizontally scrollable");await page.screenshot({path:".tmp/pipeline-mobile.png",fullPage:true});
 await page.setViewportSize({width:390,height:844});await navigate("WhatsApp");await page.getByRole("heading",{name:"WhatsApp",exact:true}).first().waitFor();await page.screenshot({path:".tmp/whatsapp-mobile.png",fullPage:true});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),"Mobile workspace must not overflow the viewport");
 await navigate("Outreach Center");await page.getByRole("heading",{name:"Research, review, communicate.",exact:true}).waitFor();
 await page.goto(`${config.APP_URL}/?page=Leads&lead=${lead.id}`);await page.getByRole("button",{name:"Contacts",exact:true}).click();await page.getByRole("heading",{name:"Public contacts",exact:true}).waitFor();assert.equal(await page.getByLabel("Basis",{exact:true}).count(),0);
 assert.deepEqual(errors,[]);console.log("Browser checks passed: profile autosave/refresh, integration masking/hydration, Mail draft save/refresh, responsive pipeline in light/dark mode, mobile WhatsApp, Outreach Center, contact validation view without eligibility evidence forms and no runtime errors.");
}finally{await browser.close();await app.close();await db.close();}
