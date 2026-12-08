import React, { useState } from "react";
import { api } from "./api";
import {useFormDraft,SaveIndicator} from "./persistence";
const currencies: Record<string, string> = {
  NGN: "₦",
  USD: "$",
  GBP: "£",
  EUR: "€",
  CAD: "C$",
  AUD: "A$",
};
const money = (v: any, currency: string, symbol?: string) =>
  `${symbol ?? currency} ${Number(v).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
const split = (value: string) =>
  value
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
function Field({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span>{title}</span>
      {children}
    </label>
  );
}
export function RegionalPricing({ state, act }: { state: any; act: any }) {
  const draft=useFormDraft("pricing:profiles",{profiles:state.pricingProfiles??[]});
  const profiles:any[]=draft.value.profiles;
  const setProfiles=(next:any)=>draft.set((value:any)=>({profiles:typeof next==="function"?next(value.profiles):next}));
  const [selected, setSelected] = useState((state.pricingProfiles ?? [])[0]?.id ?? "");
  const p = profiles.find((x) => x.id === selected);
  const update = (values: any) =>
    setProfiles(profiles.map((x) => (x.id === selected ? { ...x, ...values } : x)));
  const service = (id: string, values: any) =>
    update({ services: p.services.map((x: any) => (x.id === id ? { ...x, ...values } : x)) });
  const reload = async () => {
    const rows = await api("/pricing-profiles");
    setProfiles(rows);
  };
  if(!draft.loaded)return <section className="panel">{draft.error||"Loading saved pricing and draft values…"}</section>;
  return (
    <>
      <section className="intro">
        <div>
          <p className="eyebrow">DEVELOPER KNOWLEDGE BASE · PRICING</p>
          <h2>Independent prices for each region.</h2>
          <SaveIndicator form={draft}/><p>Edits autosave as a draft. Save a pricing profile to apply its prices to the agent.</p>
          <p>
            Assign countries, services and payment preferences. Currency totals stay separate; these
            are indicative ranges until you approve a quotation.
          </p>
        </div>
      </section>
      <div className="toolbar filters">
        <select
          aria-label="Pricing profile"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          {profiles.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} · {x.currency}
            </option>
          ))}
        </select>
        <button
          onClick={() => {
            const template = structuredClone(profiles[0] ?? state.pricingProfiles[0]);
            if (!template) return;
            const id = `region-${Date.now()}`;
            setProfiles([
              ...profiles,
              {
                ...template,
                id,
                name: "New region",
                countries: [],
                fallback: false,
                priority: 200,
              },
            ]);
            setSelected(id);
          }}
        >
          ＋ Add profile
        </button>
        <button
          className="danger"
          disabled={!p}
          onClick={() => {
            if (
              window.confirm(
                "Delete this pricing profile? Historical proposals and lead estimates are preserved; new quotes need an available profile.",
              )
            )
              void act(async () => {
                await api(`/pricing-profiles/${p.id}`, "DELETE");
                await reload();
                setSelected(profiles.find((x) => x.id !== p.id)?.id ?? "");
              }, "Pricing profile deleted");
          }}
        >
          Delete profile
        </button>
      </div>
      {p && (
        <section className="panel">
          <div className="form-grid">
            <Field title="Profile name">
              <input value={p.name} onChange={(e) => update({ name: e.target.value })} />
            </Field>
            <Field title="Currency code · independent pricing, no automatic conversion">
              <input
                list="currency-codes"
                maxLength={3}
                value={p.currency}
                onChange={(e) => {
                  const currency = e.target.value.toUpperCase();
                  update({ currency, symbol: currencies[currency] ?? p.symbol });
                }}
              />
              <datalist id="currency-codes">
                {Object.keys(currencies).map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </datalist>
            </Field>
            <Field title="Currency symbol">
              <input value={p.symbol} onChange={(e) => update({ symbol: e.target.value })} />
            </Field>
            <Field title="Assigned countries · comma separated">
              <input
                key={`${p.id}:countries`}
                defaultValue={p.countries.join(", ")}
                onBlur={(e) => update({ countries: split(e.target.value) })}
              />
            </Field>
            <Field title="Regional minimum project budget">
              <input
                type="number"
                min={0}
                value={p.minimumProjectBudget}
                onChange={(e) => update({ minimumProjectBudget: Number(e.target.value) })}
              />
            </Field>
            <Field title="Priority for overlapping country assignments">
              <input
                type="number"
                min={0}
                value={p.priority}
                onChange={(e) => update({ priority: Number(e.target.value) })}
              />
            </Field>
          </div>
          <div className="toolbar">
            <label className="check">
              <input
                type="checkbox"
                checked={p.enabled}
                onChange={(e) => update({ enabled: e.target.checked })}
              />
              Profile enabled
            </label>
            <label className="check">
              <input
                type="checkbox"
                checked={p.fallback}
                onChange={(e) => update({ fallback: e.target.checked })}
              />
              Fallback for verified locations without a more specific profile
            </label>
          </div>
          <h3>Services and price ranges</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Enabled / service</th>
                  <th>Minimum · {p.currency}</th>
                  <th>Maximum · {p.currency}</th>
                  <th>Options</th>
                  <th>Timeline</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                {p.services.map((s: any) => (
                  <tr key={s.id}>
                    <td>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={s.enabled}
                          onChange={(e) => service(s.id, { enabled: e.target.checked })}
                        />
                        <input
                          aria-label={`Service name ${s.id}`}
                          value={s.name}
                          onChange={(e) => service(s.id, { name: e.target.value })}
                        />
                      </label>
                      <Field title="Match existing service names / aliases">
                        <input
                          key={`${p.id}:${s.id}`}
                          defaultValue={s.aliases.join(", ")}
                          onBlur={(e) => service(s.id, { aliases: split(e.target.value) })}
                        />
                      </Field>
                      <small>ID: {s.id}</small>
                    </td>
                    <td>
                      <input
                        aria-label={`Minimum ${s.id}`}
                        type="number"
                        min={0}
                        value={s.min}
                        onChange={(e) => service(s.id, { min: Number(e.target.value) })}
                      />
                    </td>
                    <td>
                      <input
                        aria-label={`Maximum ${s.id}`}
                        type="number"
                        min={0}
                        value={s.max}
                        onChange={(e) => service(s.id, { max: Number(e.target.value) })}
                      />
                    </td>
                    <td>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={s.maxPlus}
                          onChange={(e) => service(s.id, { maxPlus: e.target.checked })}
                        />
                        Open-ended upper range (+)
                      </label>
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={s.recurring}
                          onChange={(e) => service(s.id, { recurring: e.target.checked })}
                        />
                        Monthly recurring
                      </label>
                    </td>
                    <td>
                      <textarea
                        aria-label={`Timeline ${s.id}`}
                        value={s.timeline}
                        onChange={(e) => service(s.id, { timeline: e.target.value })}
                      />
                    </td>
                    <td>
                      <button
                        onClick={() =>
                          update({ services: p.services.filter((v: any) => v.id !== s.id) })
                        }
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button
            onClick={() =>
              update({
                services: [
                  ...p.services,
                  {
                    id: `custom-${Date.now()}`,
                    name: "Custom service",
                    aliases: [],
                    min: 0,
                    max: 0,
                    enabled: true,
                    maxPlus: false,
                    recurring: false,
                    timeline: "To be estimated after scope review",
                  },
                ],
              })
            }
          >
            ＋ Add custom service
          </button>
          <hr />
          <h3>Regional communication and payment preferences</h3>
          <div className="form-grid">
            <Field title="Payment methods · one per line">
              <textarea
                key={`${p.id}:methods`}
                defaultValue={p.paymentMethods.join("\n")}
                onBlur={(e) =>
                  update({
                    paymentMethods: e.target.value
                      .split("\n")
                      .map((x) => x.trim())
                      .filter(Boolean),
                  })
                }
              />
            </Field>
            <Field title="Communication tone">
              <select
                value={p.communication.tone}
                onChange={(e) =>
                  update({ communication: { ...p.communication, tone: e.target.value } })
                }
              >
                {["approachable", "professional", "formal"].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </Field>
            <Field title="Upfront payment percentage">
              <input
                type="number"
                min={0}
                max={100}
                value={p.paymentTerms.upfrontPercent}
                onChange={(e) =>
                  update({
                    paymentTerms: {
                      ...p.paymentTerms,
                      upfrontPercent: Number(e.target.value),
                      completionPercent: 100 - Number(e.target.value),
                    },
                  })
                }
              />
            </Field>
            <Field title="Completion payment percentage">
              <input
                type="number"
                min={0}
                max={100}
                value={p.paymentTerms.completionPercent}
                onChange={(e) =>
                  update({
                    paymentTerms: {
                      ...p.paymentTerms,
                      completionPercent: Number(e.target.value),
                      upfrontPercent: 100 - Number(e.target.value),
                    },
                  })
                }
              />
            </Field>
            <Field title="Larger-project milestone terms">
              <textarea
                value={p.paymentTerms.milestones}
                onChange={(e) =>
                  update({ paymentTerms: { ...p.paymentTerms, milestones: e.target.value } })
                }
              />
            </Field>
            <Field title="Hosting and third-party costs">
              <textarea
                value={p.hostingCosts}
                onChange={(e) => update({ hostingCosts: e.target.value })}
              />
            </Field>
            <Field title="Regional communication notes">
              <textarea
                value={p.communication.notes}
                onChange={(e) =>
                  update({ communication: { ...p.communication, notes: e.target.value } })
                }
              />
            </Field>
          </div>
          <p className="muted">
            All financial terms require your confirmation before becoming a binding quotation. No
            automatic discounts, currency conversion or disclosure of other regional pricing.
          </p>
          <button
            className="primary"
            onClick={() =>
              act(async () => {
                await api(`/pricing-profiles/${p.id}`, "PUT", p);
                await reload();
              }, "Regional pricing saved")
            }
          >
            Save pricing profile
          </button>
        </section>
      )}
      {state.profile.pricing && (
        <section className="panel">
          <h3>Preserved previous pricing note</h3>
          <p className="muted">
            Retained for your reference. The agent now uses structured regional prices for
            estimates.
          </p>
          <pre>{state.profile.pricing}</pre>
        </section>
      )}
    </>
  );
}
export function ProspectPricing({ lead, state, act }: { lead: any; state: any; act: any }) {
  const [country, setCountry] = useState(lead.country);
  const [city, setCity] = useState(lead.city);
  const [source, setSource] = useState(lead.location_source_url ?? lead.source_url);
  const [evidence, setEvidence] = useState("");
  const [verified, setVerified] = useState(lead.location_verified);
  const [requirements, setRequirements] = useState({
    serviceId: lead.project_requirements?.serviceId ?? lead.recommended_service_id ?? "",
    scope: lead.project_requirements?.scope ?? "",
    timeline: lead.project_requirements?.timeline ?? "",
    confirmed: lead.project_requirements?.confirmed ?? false,
  });
  const [override, setOverride] = useState(!!lead.pricing_override);
  const [o, setO] = useState<any>(
    lead.pricing_override ?? {
      serviceId: requirements.serviceId,
      profileId: lead.pricing_profile_id ?? "",
      currency: lead.estimate_currency ?? "USD",
      symbol: lead.estimate_currency === "NGN" ? "₦" : "$",
      min: lead.estimated_min ?? 0,
      max: lead.estimated_max ?? 0,
      reason: "",
    },
  );
  const all = [
    ...new Map(
      (state.pricingProfiles ?? []).flatMap((p: any) => p.services).map((s: any) => [s.id, s]),
    ).values(),
  ] as any[];
  return (
    <>
      <section className="panel">
        <h3>Verified business location</h3>
        <p className="muted">
          Pricing never uses an email suffix or phone prefix as a location. Confirm location against
          an official/public source.
        </p>
        <div className="form-grid">
          <Field title="Country">
            <input value={country} onChange={(e) => setCountry(e.target.value)} />
          </Field>
          <Field title="City">
            <input value={city} onChange={(e) => setCity(e.target.value)} />
          </Field>
          <Field title="Location source URL">
            <input type="url" value={source} onChange={(e) => setSource(e.target.value)} />
          </Field>
          <Field title="Evidence / verification note">
            <textarea value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </Field>
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={verified}
            onChange={(e) => setVerified(e.target.checked)}
          />
          I verified this location using the cited source
        </label>
        <button
          className="primary"
          onClick={() =>
            act(
              () =>
                api(`/leads/${lead.id}/location`, "PUT", {
                  country,
                  city,
                  sourceUrl: source,
                  evidence,
                  verified,
                }),
              "Location reviewed and estimate refreshed",
            )
          }
        >
          Save location verification
        </button>
      </section>
      <section className="panel">
        <h3>Project scope and prospect-specific pricing</h3>
        <div className="form-grid">
          <Field title="Requested / recommended service">
            <select
              value={requirements.serviceId}
              onChange={(e) => {
                setRequirements({ ...requirements, serviceId: e.target.value });
                setO({ ...o, serviceId: e.target.value });
              }}
            >
              <option value="">Clarify service</option>
              {all.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field title="Requested timeline">
            <input
              value={requirements.timeline}
              onChange={(e) => setRequirements({ ...requirements, timeline: e.target.value })}
            />
          </Field>
        </div>
        <Field title="Actual project requirements">
          <textarea
            rows={5}
            value={requirements.scope}
            onChange={(e) => setRequirements({ ...requirements, scope: e.target.value })}
          />
        </Field>
        <label className="check">
          <input
            type="checkbox"
            checked={requirements.confirmed}
            onChange={(e) => setRequirements({ ...requirements, confirmed: e.target.checked })}
          />
          Scope reviewed by developer (still subject to client agreement)
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={override}
            onChange={(e) => setOverride(e.target.checked)}
          />
          Use an explicit pricing override for this prospect
        </label>
        {override && (
          <div className="form-grid">
            <Field title="Pricing profile override">
              <select
                value={o.profileId}
                onChange={(e) => setO({ ...o, profileId: e.target.value })}
              >
                <option value="">Use location-selected profile</option>
                {state.pricingProfiles.map((p: any) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.currency}
                  </option>
                ))}
              </select>
            </Field>
            <Field title="Currency">
              <input
                maxLength={3}
                value={o.currency}
                onChange={(e) => setO({ ...o, currency: e.target.value.toUpperCase() })}
              />
            </Field>
            <Field title="Symbol">
              <input value={o.symbol} onChange={(e) => setO({ ...o, symbol: e.target.value })} />
            </Field>
            <Field title="Minimum">
              <input
                type="number"
                min={0}
                value={o.min}
                onChange={(e) => setO({ ...o, min: Number(e.target.value) })}
              />
            </Field>
            <Field title="Maximum">
              <input
                type="number"
                min={0}
                value={o.max}
                onChange={(e) => setO({ ...o, max: Number(e.target.value) })}
              />
            </Field>
            <Field title="Override reason">
              <textarea value={o.reason} onChange={(e) => setO({ ...o, reason: e.target.value })} />
            </Field>
          </div>
        )}
        <button
          className="primary"
          onClick={() =>
            act(
              () =>
                api(`/leads/${lead.id}/pricing`, "PUT", {
                  requirements,
                  override: override
                    ? {
                        ...o,
                        serviceId: requirements.serviceId,
                        profileId: o.profileId || undefined,
                      }
                    : null,
                }),
              "Scope and pricing saved",
            )
          }
        >
          Save scope and pricing
        </button>
        <hr />
        <h3>Current stored opportunity estimate</h3>
        {lead.estimated_min !== null && lead.estimated_max !== null ? (
          <p>
            <strong>
              {money(lead.estimated_min, lead.estimate_currency)}–
              {money(lead.estimated_max, lead.estimate_currency)}
            </strong>{" "}
            · {lead.recommended_service_id}
            <small>
              {lead.pricing_profile_id} · Confidence{" "}
              {Math.round(Number(lead.estimation_confidence) * 100)}%
            </small>
          </p>
        ) : (
          <p className="muted">No confirmed-location estimate yet.</p>
        )}
        <p className="muted">{lead.estimation_explanation}</p>
      </section>
    </>
  );
}
export function RegionalMetrics({ metrics }: { metrics: any }) {
  return (
    <section className="panel regional-financials">
      <h3>Regional financials · currencies kept separate</h3>
      {metrics.regionalPipeline?.length ? (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Region / profile</th>
                <th>Currency</th>
                <th>Opportunities</th>
                <th>Pipeline range</th>
                <th>Average project estimate</th>
              </tr>
            </thead>
            <tbody>
              {metrics.regionalPipeline.map((x: any) => (
                <tr key={`${x.region}:${x.pricing_profile}:${x.currency}:${x.billing_period}`}>
                  <td>
                    {x.region}
                    <small>
                      {x.pricing_profile} - {x.billing_period}
                    </small>
                  </td>
                  <td>{x.currency}</td>
                  <td>{x.opportunities}</td>
                  <td>
                    {money(x.minimum, x.currency)}–{money(x.maximum, x.currency)}
                  </td>
                  <td>{money(x.average_project_value, x.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted">
          Verified location and a priced relevant service are required before adding estimated
          pipeline value.
        </p>
      )}
      <h4>Confirmed revenue by service and currency</h4>
      {metrics.revenueByService?.length ? (
        metrics.revenueByService.map((r: any) => (
          <div className="summary-line" key={`${r.currency}:${r.service}`}>
            <span>
              {r.service} · {r.currency}
            </span>
            <strong>{money(r.amount, r.currency)}</strong>
          </div>
        ))
      ) : (
        <p className="muted">No confirmed revenue recorded.</p>
      )}
      <div className="two-col">
        <div>
          <h4>Conversions by country</h4>
          {metrics.byCountry?.map((x: any) => (
            <div className="summary-line" key={x.country}>
              <span>{x.country}</span>
              <strong>
                {x.won}/{x.discovered} · {(Number(x.conversion_rate) * 100).toFixed(1)}%
              </strong>
            </div>
          ))}
        </div>
        <div>
          <h4>Regional discovery performance</h4>
          {metrics.regionalDiscovery?.map((x: any, i: number) => (
            <div className="summary-line" key={i}>
              <span>
                {x.region} · {x.source}
                <small>{x.strategy ?? "Shared discovery"}</small>
              </span>
              <strong>
                {x.qualified}/{x.discovered} qualified
              </strong>
            </div>
          ))}
        </div>
      </div>
      <p className="muted">
        No exchange rate has been applied. Estimates are separate from actual receipts, and unknown
        historical currencies are excluded.
      </p>
    </section>
  );
}
