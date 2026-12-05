import type { Config, Settings } from "./config.js";
import { activity, reserve, usage, type Database } from "./db.js";
import { apiJson } from "./network.js";
export async function verifyPlaceLocation(
  db: Database,
  c: Config,
  s: Settings,
  businessId: string,
) {
  const key = c.integrations.GOOGLE_PLACES_API_KEY;
  if (!key) return;
  const row = (
    await db.query(
      "SELECT b.*,i.value AS place_id FROM businesses b JOIN identifiers i ON i.business_id=b.id WHERE b.id=$1 AND i.kind='google-places'",
      [businessId],
    )
  ).rows[0];
  if (!row || row.location_verified) return;
  if (!(await reserve(db, "api", s.discoveryCallCost, s.dailyApiBudget))) return;
  const result = await apiJson(
    `https://places.googleapis.com/v1/places/${encodeURIComponent(row.place_id)}`,
    { headers: { "X-Goog-Api-Key": key, "X-Goog-FieldMask": "addressComponents,googleMapsUri" } },
  );
  await usage(db, "api", "google-place-location", s.discoveryCallCost);
  const country = result.addressComponents?.find((x: any) =>
    x.types?.includes("country"),
  )?.longText;
  if (!country) return;
  await db.query(
    "UPDATE businesses SET country=$2,location_verified=true,location_source_url=$3,location_verified_at=now() WHERE id=$1",
    [businessId, country, result.googleMapsUri ?? row.source_url],
  );
  await activity(
    db,
    "research",
    "Business country verified from Places address components",
    businessId,
  );
}
