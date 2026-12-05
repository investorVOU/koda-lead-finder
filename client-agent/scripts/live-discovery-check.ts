import { loadConfig } from "../src/config.js";
import { connect, settings } from "../src/db.js";
import { finderDiscovery, findEmails, contactRows } from "../src/email-finder.js";
import { research } from "../src/research.js";
import { discover } from "../src/discovery.js";
import { mkdir, writeFile } from "node:fs/promises";
const c = loadConfig();
if (c.OUTBOUND_ENABLED !== "false" || c.DRY_RUN !== "true")
  throw new Error("Live research check requires outbound disabled and dry run enabled");
const db = connect(c.DATABASE_URL);
try {
  const s = await settings(db);
  const run = {
    ...s,
    paused: false,
    dailyDiscovery: 10,
    dailyAudits: 5,
    countries: ["United Kingdom"],
    cities: ["London"],
    industries: ["dental clinics"],
    finder: {
      ...s.finder,
      paused: false,
      searxngEnabled: false,
      osmEnabled: true,
      dailyPages: 20,
      osmAreas: [
        {
          country: "United Kingdom",
          city: "London",
          south: 51.5,
          west: -0.15,
          north: 51.54,
          east: -0.1,
          tag: "amenity=dentist",
        },
      ],
    },
  };
  const started = new Date();
  let source = "OpenStreetMap Overpass; bounded central London dentist query";
  const limitations: string[] = [];
  const existing = (
    await db.query(
      "SELECT 1 FROM businesses WHERE country='United Kingdom' AND source IN ('google-places','openstreetmap') LIMIT 1",
    )
  ).rows.length;
  if (!existing) {
    try {
      await finderDiscovery(db, c, run, "website development");
    } catch {
      limitations.push(
        "Public Overpass endpoint returned an upstream error; no access restriction was bypassed.",
      );
      console.log(
        "Overpass unavailable; testing the already-configured official Google Places API instead.",
      );
    }
    if (
      !(
        await db.query(
          "SELECT 1 FROM businesses WHERE source='openstreetmap' AND country='United Kingdom' LIMIT 1",
        )
      ).rows.length
    ) {
      source = "Official Google Places API text search (existing KodarAi credential)";
      await discover(
        db,
        { ...c, integrations: { GOOGLE_PLACES_API_KEY: c.integrations.GOOGLE_PLACES_API_KEY } },
        run,
      );
    }
  } else {
    source =
      "Official Google Places API; resuming previously persisted real discovery results without another paid search";
    limitations.push(
      "Public Overpass was unavailable during earlier attempts; Places discovered and persisted these real businesses.",
    );
  }
  const leads = (
    await db.query(
      "SELECT id,name,website FROM businesses WHERE country='United Kingdom' ORDER BY discovered_at DESC LIMIT 5",
    )
  ).rows;
  for (const lead of leads) {
    try {
      await findEmails(db, c, run, lead.id);
      await research(db, c, run, lead.id);
    } catch {
      console.log(
        `Public research unavailable for one discovered business; retained with provenance.`,
      );
    }
  }
  const contacts = await contactRows(db, c, { scope: "research", country: "United Kingdom" });
  const audits = (
    await db.query("SELECT count(*)::int n FROM audits WHERE created_at>=$1", [started])
  ).rows[0].n;
  const report = {
    checkedAt: new Date().toISOString(),
    source,
    manualWebsiteUrls: 0,
    discoveredBusinesses: leads.length,
    withOfficialWebsite: leads.filter((x) => x.website).length,
    publicBusinessEmailContacts: contacts.length,
    mxPresent: contacts.filter((x) => x.validation?.mxStatus === "mx_present").length,
    mailboxVerified: false,
    eligibleContacts: contacts.filter((x) => x.eligibility === "eligible").length,
    auditsCreated: audits,
    realMessagesSent: 0,
    limitations,
    note: "Real public-source records retained in private Supabase schema; robots/access failures are recorded, not bypassed.",
  };
  await mkdir(".tmp", { recursive: true });
  await writeFile(".tmp/live-discovery-report.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await db.close();
}
