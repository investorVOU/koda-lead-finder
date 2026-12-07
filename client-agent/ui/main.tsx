import React, { useState, useEffect, useCallback, useRef, useId } from "react";
import { createRoot } from "react-dom/client";
import { api, setCsrf, download } from "./api";
import "./style.css";
import { RegionalPricing, ProspectPricing, RegionalMetrics } from "./regional";
import { Integrations, OperationControls } from "./integrations";
import { Contacts, BusinessContacts } from "./contacts";
import { Diagnostics } from "./diagnostics";
import {BusinessCommunication} from "./business-communication";
import {BusinessMail} from "./business-mail";
import { CommunicationWorkspace } from "./workspace";
import { useConfiguration, useFormDraft, SaveIndicator, flushPendingForms } from "./persistence";
import { EvidenceReview } from "./evidence";

const pages = [
  "Overview",
  "Email Finder",
  "Contacts",
  "Leads",
  "Opportunities",
  "Outreach Center",
  "Mail",
  "WhatsApp",
  "Unified Inbox",
  "Sales Pipeline",
  "Agent Activity",
  "Regional Pricing",
  "Settings",
];
const stamp = (v: any) => (v ? new Date(v).toLocaleString() : "—");
const list = (s: string) =>
  s
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean);
function Badge({ children, good = false }: { children: React.ReactNode; good?: boolean }) {
  return <span className={`badge ${good ? "good" : ""}`}>{children}</span>;
}
function Empty({
  text = "Nothing here yet. Start discovery or import your business contacts.",
}: {
  text?: string;
}) {
  return (
    <div className="empty">
      <span>↗</span>
      <p>{text}</p>
    </div>
  );
}
function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const labelId=useId();
  return (
    <label className="field">
      <span id={labelId}>{label}</span>
      {React.Children.map(children,child=>React.isValidElement(child)&&typeof child.type==="string"&&["input","select","textarea"].includes(child.type)?React.cloneElement(child as React.ReactElement<any>,{"aria-labelledby":labelId}):child)}
    </label>
  );
}
function JsonEditor({
  label,
  value,
  onChange,
}: {
  label: string;
  value: any;
  onChange: (v: any) => void;
}) {
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [error, setError] = useState("");
  useEffect(() => setText(JSON.stringify(value, null, 2)), [value]);
  return (
    <Field label={label}>
      <textarea
        className="code"
        rows={8}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setError("");
          } catch {
            setError(`Invalid JSON value: ${e.target.value.slice(0, 120) || "<empty>"}; expected valid JSON syntax (object for mapped fields, array for strategies)`);
          }
        }}
      />
      {error && <small className="error">{error}</small>}
    </Field>
  );
}
function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <main className="login">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const data = await api("/login", "POST", { password });
            setCsrf(data.csrf);
            onLogin();
          } catch (err) {
            setError((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="brand">
          <span>K</span> KodarAi <small>PRIVATE WORKSPACE</small>
        </div>
        <h1>
          Your next client
          <br />
          starts here.
        </h1>
        <p>Sign in to your client acquisition agent.</p>
        <Field label="Owner password">
          <input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </Field>
        {error && <p className="error">{error}</p>}
        <button className="primary" disabled={busy}>
          {busy ? "Signing in…" : "Open workspace →"}
        </button>
      </form>
    </main>
  );
}
const policyCountries = [
  "Nigeria",
  "United States",
  "United Kingdom",
  "Canada",
  "United Arab Emirates",
  "South Africa",
];

const recommendedPolicies = {
  countryPolicies: Object.fromEntries(policyCountries.map((country) => [country, {
    enabled: true,
    basis: "reviewed_business_contact",
    reviewNote: "Operator-reviewed public business-contact jurisdiction policy; verify consent and provider requirements before outbound.",
  }])),
  timezones: {
    Nigeria: "Africa/Lagos",
    "United States": "America/New_York",
    "United Kingdom": "Europe/London",
    Canada: "America/Toronto",
    "United Arab Emirates": "Asia/Dubai",
    "South Africa": "Africa/Johannesburg",
  },
  strategies: policyCountries.map((country) => ({
    id: country.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/-$/, ""),
    name: country,
    enabled: true,
    countries: [country],
    cities: [],
    industries: ["real estate", "professional services", "hospitality", "local services"],
    preferredServices: [],
    dailyDiscovery: 100,
    dailyOutreach: 10,
    dailyApiBudget: 5,
    minScore: 70,
    minProjectValue: 0,
    currency: country === "Nigeria" ? "NGN" : country === "United Kingdom" ? "GBP" : country === "United Arab Emirates" ? "AED" : country === "South Africa" ? "ZAR" : country === "Canada" ? "CAD" : "USD",
  })),
  weights: { need: 30, intent: 25, fit: 15, activity: 5, value: 5, contact: 10, confidence: 10 },
};

function App() {
  const [signed, setSigned] = useState<boolean | null>(null);
  const [navigationOpen, setNavigationOpen] = useState(false);
  const sidebar = useRef<HTMLElement>(null);
  const navigationToggle = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState(() => {
    const query = new URLSearchParams(location.search);
    if (query.has("gmail_setup")) return "Settings";
    const requested = query.get("page") ?? "Overview";
    return pages.includes(requested) ? requested : "Overview";
  });
  useEffect(() => {
    const url = new URL(location.href);
    url.searchParams.set("page", page);
    history.replaceState(null, "", url);
    window.scrollTo({ top: 0, behavior: "auto" });
  }, [page]);
  useEffect(() => setNavigationOpen(false), [page, signed]);
  useEffect(() => {
    if (!navigationOpen || !signed) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    sidebar.current?.querySelector<HTMLButtonElement>(".sidebar-close")?.focus();
    const keyboard = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setNavigationOpen(false);
      }
      if (event.key !== "Tab") return;
      const controls = [...(sidebar.current?.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], input, select, textarea, [tabindex='0']") ?? [])]
        .filter((element) => element.getClientRects().length);
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first && last) {
        event.preventDefault(); last.focus();
      } else if (!event.shiftKey && document.activeElement === last && first) {
        event.preventDefault(); first.focus();
      }
    };
    const desktop = window.matchMedia("(min-width: 761px)");
    const resize = () => { if (desktop.matches) setNavigationOpen(false); };
    desktop.addEventListener("change", resize);
    document.addEventListener("keydown", keyboard);
    return () => {
      document.body.style.overflow = previousOverflow;
      desktop.removeEventListener("change", resize);
      document.removeEventListener("keydown", keyboard);
      navigationToggle.current?.focus({ preventScroll: true });
    };
  }, [navigationOpen, signed]);
  const [state, setState] = useState<any>(null);
  const [metrics, setMetrics] = useState<any>(null);
  const [leads, setLeads] = useState<any[]>([]);
  const [selected, setSelected] = useState<string | null>(()=>new URLSearchParams(location.search).get("lead"));
  const [selectedTab,setSelectedTab]=useState("Research");
  const [detail, setDetail] = useState<any>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState("");
  const [stage, setStage] = useState("");
  const [minScore, setMinScore] = useState(0);
  const [countryFilter, setCountryFilter] = useState("");
  const [evidenceFilter,setEvidenceFilter] = useState("");
  const [currencyFilter, setCurrencyFilter] = useState("");
  const [profileFilter, setProfileFilter] = useState("");
  const [serviceFilter, setServiceFilter] = useState("");
  const [minValue, setMinValue] = useState("");
  const [maxValue, setMaxValue] = useState("");
  const load = useCallback(async () => {
    try {
      const [s, m, l] = await Promise.all([
        api("/state"),
        api("/analytics"),
        api(
          `/leads?search=${encodeURIComponent(search)}&stage=${encodeURIComponent(stage)}&minScore=${minScore}&country=${encodeURIComponent(countryFilter)}&currency=${currencyFilter}&pricingProfile=${profileFilter}&service=${serviceFilter}&minValue=${minValue || 0}&maxValue=${maxValue || 1e12}&evidence=${evidenceFilter}`,
        ),
      ]);
      setState(s);
      setMetrics(m);
      setLeads(l);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [
    search,
    stage,
    minScore,
    countryFilter,
    evidenceFilter,
    currencyFilter,
    profileFilter,
    serviceFilter,
    minValue,
    maxValue,
  ]);
  useEffect(() => {
    api("/me")
      .then((m) => {
        setCsrf(m.csrf);
        setSigned(true);
      })
      .catch(() => setSigned(false));
  }, []);
  useEffect(() => {
    if (!signed) return;
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [signed, load]);
  useEffect(() => {
    if (!selected) {
      setDetail(null);
      return;
    }
    let active = true;
    const loadDetail = () =>
      api(`/leads/${selected}`)
        .then((d) => {
          if (active) setDetail(d);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    void loadDetail();
    const timer = setInterval(() => void loadDetail(), 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [selected]);
  const act = async (work: () => Promise<any>, message = "Saved") => {
    setBusy(true);
    setError("");
    try {
      await work();
      setNotice(message);
      await load();
      if (selected) setDetail(await api(`/leads/${selected}`));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (signed === null) return <main className="loading">Opening workspace…</main>;
  if (!signed) return <Login onLogin={() => setSigned(true)} />;
  if (!state || !metrics) return <main className="loading">{error || "Loading workspace…"}</main>;
  return (
    <div className="shell">
      <div className="mobile-topbar">
        <button ref={navigationToggle} type="button" aria-controls="dashboard-sidebar" aria-expanded={navigationOpen} aria-label="Open navigation" onClick={() => setNavigationOpen(true)}>
          <span aria-hidden="true">☰</span> Menu
        </button>
        <strong>KodarAi <small>Client agent</small></strong>
      </div>
      {navigationOpen && <button type="button" className="sidebar-backdrop" tabIndex={-1} aria-label="Close navigation backdrop" onClick={() => setNavigationOpen(false)} />}
      <aside ref={sidebar} id="dashboard-sidebar" className={navigationOpen ? "is-open" : ""} role={navigationOpen ? "dialog" : undefined} aria-modal={navigationOpen ? true : undefined} aria-label="Dashboard navigation">
        <button type="button" className="sidebar-close" aria-label="Close navigation" onClick={() => setNavigationOpen(false)}>✕ Close menu</button>
        <div className="brand">
          <span>K</span> KodarAi
        </div>
        <div className="workspace-label">
          CLIENT ACQUISITION <Badge>Private</Badge>
        </div>
        <nav aria-label="Dashboard pages">
          {pages.map((name) => (
            <React.Fragment key={name}>
            {name === "Outreach Center" && <p className="nav-section">Communication</p>}
            {name === "Sales Pipeline" && <p className="nav-section">Operations</p>}
            <button
              key={name}
              className={page === name ? "active" : ""}
              aria-current={page === name ? "page" : undefined}
              onClick={() => void flushPendingForms().then(()=>{setPage(name);setSelected(null);setNavigationOpen(false);}).catch(e=>setError(e.message))}
            >
              <span aria-hidden="true">
                {({Overview:"O","Email Finder":"@",Contacts:"C",Leads:"L",Opportunities:">","Outreach Center":"↗",Mail:"✉",WhatsApp:"W","Unified Inbox":"I","Sales Pipeline":"P","Agent Activity":"A","Regional Pricing":"R",Settings:"S"} as Record<string,string>)[name]}
              </span>
              {name === "Mail" ? "Business emails" : name === "Leads"
                ? "Businesses"
                : name === "Opportunities"
                  ? "Qualified Leads"
                  : name}
            </button>
            </React.Fragment>
          ))}
        </nav>
        <div className="sidebar-bottom">
          <div className={`status-dot ${!state.settings.paused ? "running" : ""}`} />
          <strong>{state.settings.paused ? "Agent paused" : "Agent running"}</strong>
          <small>{state.settings.mode} mode · Groq Cloud</small>
          <button
            onClick={() =>
              act(
                () =>
                  flushPendingForms().then(()=>api("/logout", "POST", {})).then(() => {
                    setSigned(false);
                    setCsrf("");
                  }),
                "Signed out",
              )
            }
          >
            Sign out ↗
          </button>
        </div>
      </aside>
      <main className="content" inert={navigationOpen}>
        <header>
          <div>
            <p className="eyebrow">YOUR BUSINESS DEVELOPMENT WORKSPACE</p>
            <h1>{page === "Mail" ? "Business emails" : page}</h1>
          </div>
          <div className="toolbar">
            <button
              onClick={() => {
                setSelected(null);
                setPage("Settings");
              }}
            >
              Settings &amp; integrations
            </button>
            <Badge good={metrics.health.some((x: any) => x.healthy)}>
              {metrics.health.some((x: any) => x.healthy) ? "Worker online" : "Worker offline"}
            </Badge>
            <button
              disabled={busy}
              onClick={() =>
                act(
                  () => api("/pause", "POST", { paused: !state.settings.paused }),
                  state.settings.paused ? "Agent resumed" : "Agent paused",
                )
              }
            >
              {state.settings.paused ? "▶ Resume agent" : "Ⅱ Pause agent"}
            </button>
          </div>
        </header>
        {error && (
          <div role="alert" className="banner error">
            {error}
            <button onClick={() => setError("")}>×</button>
          </div>
        )}
        {notice && (
          <div role="status" className="banner">
            {notice}
            <button onClick={() => setNotice("")}>×</button>
          </div>
        )}
        {!state.settings.activated && (
          <div className="info-strip">
            <span>Research first.</span> Outbound has not been activated. Configure your identity,
            channels and recipient eligibility in Settings.
          </div>
        )}
        {selected && detail ? (
          <LeadDetail key={detail.id} lead={detail} state={state} act={act} initialTab={selectedTab} close={() => {setSelected(null);setSelectedTab("Research");}} />
        ) : (
          <>
            {page === "Mail" && <BusinessMail/>}
            {page === "WhatsApp" && <CommunicationWorkspace key="whatsapp" channel="whatsapp" state={state}/>}
            {page === "Outreach Center" && <OutreachCenter state={state}/>}
            {page === "Overview" && (
              <>
                <OperationControls act={act} />
                <RegionalMetrics metrics={metrics} />
                <section className="intro">
                  <div>
                    <p className="eyebrow">FROM OPPORTUNITY TO CONVERSATION</p>
                    <h2>A clearer path to your next client.</h2>
                    <p>
                      Discover businesses, understand what they need, and keep every conversation in
                      view.
                    </p>
                  </div>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => act(() => api("/discover", "POST", {}), "Discovery queued")}
                  >
                    Discover businesses ↗
                  </button>
                </section>
                <div className="metric-grid">
                  {[
                    ["Discovered today", metrics.today],
                    ["Qualified leads", metrics.qualified],
                    ["High priority", metrics.priority],
                    ["Messages sent", metrics.sent],
                    ["Positive replies", metrics.positive],
                    ["Meetings booked", metrics.meetings],
                    ["Clients acquired", metrics.clients],
                    ["AI + API costs", `$${metrics.cost.toFixed(3)}`],
                  ].map(([label, value]) => (
                    <div className="metric" key={label}>
                      <p>{label}</p>
                      <strong>{value}</strong>
                    </div>
                  ))}
                </div>
                <div className="two-col">
                  <section className="panel">
                    <div className="panel-title">
                      <h3>Opportunities to explore</h3>
                      <button className="text" onClick={() => setPage("Opportunities")}>
                        View all →
                      </button>
                    </div>
                    {leads.filter((l) => l.score >= state.settings.minScore).length ? (
                      leads
                        .filter((l) => l.score >= state.settings.minScore)
                        .slice(0, 5)
                        .map((l) => (
                          <button className="lead-row" key={l.id} onClick={() => setSelected(l.id)}>
                            <div>
                              <strong>{l.name}</strong>
                              <small>
                                {l.industry} · {l.country}
                              </small>
                            </div>
                            <Badge good>{l.score}</Badge>
                          </button>
                        ))
                    ) : (
                      <Empty text="Qualified opportunities will appear here as your agent researches real businesses." />
                    )}
                  </section>
                  <section className="panel">
                    <h3>Revenue & pipeline</h3>
                    <p className="muted">
                      Pipeline estimates are grouped by currency and pricing profile below.
                    </p>
                    {metrics.revenue.length ? (
                      metrics.revenue.map((r: any) => (
                        <div className="summary-line" key={r.currency}>
                          <span>Confirmed revenue · {r.currency}</span>
                          <strong>{r.amount.toLocaleString()}</strong>
                        </div>
                      ))
                    ) : (
                      <p className="muted">No confirmed revenue recorded.</p>
                    )}
                    <div className="summary-line">
                      <span>Proposals generated</span>
                      <strong>{metrics.proposals}</strong>
                    </div>
                    <div className="summary-line">
                      <span>Delivered · verified provider events</span>
                      <strong>{metrics.delivered}</strong>
                    </div>
                    <p className="muted">Pipeline estimates are separate from payments received.</p>
                  </section>
                </div>
                <section className="panel">
                  <h3>Source performance</h3>
                  {metrics.bySource.length ? (
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>Source</th>
                            <th>Businesses</th>
                            <th>Qualified</th>
                            <th>Sent</th>
                            <th>Positive replies</th>
                            <th>Won</th>
                          </tr>
                        </thead>
                        <tbody>
                          {metrics.bySource.map((r: any) => (
                            <tr key={r.source}>
                              <td>{r.source}</td>
                              <td>{r.businesses}</td>
                              <td>{r.qualified}</td>
                              <td>{r.sent}</td>
                              <td>{r.positive}</td>
                              <td>{r.won}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty text="Source performance appears once discovery has run." />
                  )}
                  {metrics.recommendations.map((v: string) => (
                    <p key={v}>{v}</p>
                  ))}
                </section>
              </>
            )}
            {page === "Regional Pricing" && <RegionalPricing state={state} act={act} />}
            {page === "Contacts" && <Contacts openBusiness={(id,tab="Research")=>{setSelectedTab(tab);setSelected(id);}} />}
            {page === "Email Finder" && (
              <EmailFinder state={state} act={act} select={(id,tab)=>{setSelectedTab(tab??"Research");setSelected(id);}} />
            )}
            {["Leads", "Opportunities", "Unified Inbox"].includes(page) && (
              <>
                <div className="toolbar filters">
                  <input
                    aria-label="Search businesses"
                    placeholder="Search businesses or industries…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                  <select
                    aria-label="Pipeline stage"
                    value={stage}
                    onChange={(e) => setStage(e.target.value)}
                  >
                    <option value="">All stages</option>
                    {state.stages.map((s: string) => (
                      <option key={s}>{s}</option>
                    ))}
                  </select>
                  <select aria-label="Evidence Discovery" value={evidenceFilter} onChange={e=>setEvidenceFilter(e.target.value)}><option value="">All evidence</option><option value="active">Active service requests · dated within 90 days</option><option value="pending">Evidence awaiting owner review</option><option value="invitation_to_respond">Invitations to respond</option><option value="inbound_inquiry">Inbound inquiries</option><option value="buying_intent">Buying intent</option></select>
                  <Field label="Minimum score">
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={minScore}
                      onChange={(e) => setMinScore(Number(e.target.value))}
                    />
                  </Field>
                  <select
                    aria-label="Filter country"
                    value={countryFilter}
                    onChange={(e) => setCountryFilter(e.target.value)}
                  >
                    <option value="">All countries</option>
                    {state.settings.countries.map((c: string) => (
                      <option key={c}>{c}</option>
                    ))}
                  </select>
                  <select
                    aria-label="Filter currency"
                    value={currencyFilter}
                    onChange={(e) => setCurrencyFilter(e.target.value)}
                  >
                    <option value="">All currencies</option>
                    {[...new Set(state.pricingProfiles.map((p: any) => p.currency))].map(
                      (c: any) => (
                        <option key={c}>{c}</option>
                      ),
                    )}
                  </select>
                  <select
                    aria-label="Filter pricing profile"
                    value={profileFilter}
                    onChange={(e) => setProfileFilter(e.target.value)}
                  >
                    <option value="">All pricing profiles</option>
                    {state.pricingProfiles.map((p: any) => (
                      <option value={p.id} key={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Filter service ID"
                    placeholder="Service ID"
                    value={serviceFilter}
                    onChange={(e) => setServiceFilter(e.target.value)}
                  />
                  <input
                    aria-label="Minimum estimated value"
                    type="number"
                    min={0}
                    placeholder="Minimum estimate"
                    value={minValue}
                    onChange={(e) => setMinValue(e.target.value)}
                  />
                  <input
                    aria-label="Maximum estimated value"
                    type="number"
                    min={0}
                    placeholder="Maximum estimate"
                    value={maxValue}
                    onChange={(e) => setMaxValue(e.target.value)}
                  />
                  <button
                    onClick={() =>
                      act(
                        async () => {
                          const visible = leads.filter(
                            (l) => page !== "Opportunities" || l.score >= state.settings.minScore,
                          );
                          return api("/leads/send-mail", "POST", {
                            ids: visible.map((l: any) => l.id),
                          });
                        },
                        "Mail preparation queued for displayed businesses",
                      )
                    }
                    disabled={busy || !leads.length}
                  >
                    Send mail to all displayed businesses
                  </button>
                  <a className="button" href="/api/leads.csv">
                    Export CSV
                  </a>
                </div>
                <NewLead act={act} />
                <section className="panel">
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Business</th>
                          <th>Country / industry</th>
                          <th>Score</th>
                          <th>Stage</th>
                          <th>Opportunity</th>
                          <th>Contacts</th>
                        </tr>
                      </thead>
                      <tbody>
                        {leads
                          .filter(
                            (l) => page !== "Opportunities" || l.score >= state.settings.minScore,
                          )
                          .map((l) => (
                            <tr key={l.id}>
                              <td>
                                <button
                                  className="text business-link"
                                  onClick={() => setSelected(l.id)}
                                >
                                  {l.name}
                                </button>
                                <small>{l.domain ?? "Website not listed"}</small>
                              </td>
                              <td>
                                {l.country}
                                <small>{l.industry}</small>
                              </td>
                              <td>
                                <Badge good={l.score >= 70}>{l.score}</Badge>
                              </td>
                              <td>{l.stage}</td>
                              <td>{l.opportunity?.service ?? "Research pending"}</td>
                              <td>
                                <BusinessContacts lead={l} openCommunication={(tab)=>{setSelectedTab(tab);setSelected(l.id);}} />
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </div>
                  {!leads.length && <Empty />}
                  <p className="muted">
                    Showing up to 100 matching businesses. Use filters to narrow results; the inbox
                    is available inside each business.
                  </p>
                </section>
              </>
            )}
            {page === "Sales Pipeline" && (
              <div className="kanban">
                {state.stages.map((s: string) => (
                  <section className="column" key={s}>
                    <h3>
                      {s} <Badge>{leads.filter((l) => l.stage === s).length}</Badge>
                    </h3>
                    {leads
                      .filter((l) => l.stage === s)
                      .map((l) => (
                        <section
                          className="kanban-card"
                          key={l.id}
                        >
                          <button className="text business-link" onClick={()=>{setSelectedTab("Research");setSelected(l.id);}}><strong>{l.name}</strong></button>
                          <small>
                            {l.country} · {l.score}
                          </small>
                          <p>{l.opportunity?.service}</p>
                          <div className="toolbar"><button className="whatsapp-button" onClick={()=>{setSelectedTab("WhatsApp manual");setSelected(l.id);}}>WhatsApp</button><button className="email-button" onClick={()=>{setSelectedTab("Email");setSelected(l.id);}}>✉ Email</button><button onClick={()=>{setSelectedTab("Communication progress");setSelected(l.id);}}>Communication progress</button></div>
                        </section>
                      ))}
                  </section>
                ))}
              </div>
            )}
            {page === "Agent Activity" && <Activity act={act} />}
            {page === "Settings" && <Settings state={state} act={act} />}
          </>
        )}
      </main>
    </div>
  );
}
function EmailFinder({
  state,
  act,
  select,
}: {
  state: any;
  act: any;
  select: (id: string,tab?:string) => void;
}) {
  const [search, setSearch] = useState("");
  const [country, setCountry] = useState("");
  const [industry, setIndustry] = useState("");
  const [scope, setScope] = useState("research");
  const [rows, setRows] = useState<any[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [keyword, setKeyword] = useState("");
  const [history, setHistory] = useState<any>(null);
  const [error, setError] = useState("");
  const [showImport, setShowImport] = useState(false);
  const [importText, setImportText] = useState("");
  const [format, setFormat] = useState("csv");
  const load = useCallback(async () => {
    try {
      setRows(
        await api(`/finder/contacts?${new URLSearchParams({ search, country, industry, scope })}`),
      );
      setHistory(await api("/finder/history"));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [search, country, industry, scope]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => clearInterval(timer);
  }, [load]);
  useEffect(() => {
    setSelected(new Set());
  }, [search, country, industry, scope]);
  const copy = async (values: string[]) => {
    try {
      await navigator.clipboard.writeText([...new Set(values)].join("\n"));
      setError(`${values.length} email addresses copied.`);
    } catch {
      setError("Clipboard permission unavailable. Use TXT download.");
    }
  };
  return (
    <>
      <section className="intro">
        <div>
          <p className="eyebrow">PUBLIC BUSINESS CONTACT RESEARCH</p>
          <h2>Find the right business. Keep the evidence.</h2>
          <p>
            Native extraction and DNS checks. Every contact keeps its source and outreach status.
          </p>
        </div>
        <Badge good={!state.settings.finder.paused}>
          {state.settings.finder.paused ? "Discovery paused" : "Discovery running"}
        </Badge>
      </section>
      <section className="panel">
        <div className="toolbar">
          <input
            aria-label="Discovery keywords"
            placeholder="Discovery keyword, e.g. booking system"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          <button
            className="primary"
            onClick={() =>
              act(async () => {
                await api("/finder/control", "POST", {
                  action: "start",
                  keyword: keyword || undefined,
                });
                await load();
              }, "Email discovery queued")
            }
          >
            Start discovery ↗
          </button>
          <button
            onClick={() =>
              act(
                () =>
                  api("/finder/control", "POST", {
                    action: state.settings.finder.paused ? "resume" : "pause",
                  }),
                "Finder state updated",
              )
            }
          >
            {state.settings.finder.paused ? "Resume" : "Pause"}
          </button>
          <label className="check">
            <input
              type="checkbox"
              checked={state.settings.finder.scheduled}
              onChange={(e) =>
                act(
                  () =>
                    api("/settings", "PUT", {
                      finder: { scheduled: e.target.checked },
                    }),
                  "Schedule updated",
                )
              }
            />
            Scheduled discovery
          </label>
        </div>
        <p className="muted">
          Uses your configured targets and sources. Configure SearXNG or bounded OpenStreetMap
          searches in Settings, or research websites already in Leads.
        </p>
      </section>
      <div className="toolbar filters">
        <input
          aria-label="Search contacts"
          placeholder="Search email or business…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          aria-label="Contact country"
          value={country}
          onChange={(e) => setCountry(e.target.value)}
        >
          <option value="">All countries</option>
          {state.settings.countries.map((x: string) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select
          aria-label="Contact industry"
          value={industry}
          onChange={(e) => setIndustry(e.target.value)}
        >
          <option value="">All industries</option>
          {state.settings.industries.map((x: string) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <select
          aria-label="Export eligibility scope"
          value={scope}
          onChange={(e) => setScope(e.target.value)}
        >
          <option value="research">Research contacts</option>
          <option value="eligible">Eligible for communication</option>
        </select>
      </div>
      <div className="toolbar action-bar">
        <span>
          {rows.length} contacts · {selected.size} selected
        </span>
        <button
          onClick={() => copy(rows.filter((r) => selected.has(r.id)).map((r) => r.address))}
          disabled={!selected.size}
        >
          Copy selected
        </button>
        <button onClick={() => copy(rows.map((r) => r.address))} disabled={!rows.length}>
          Copy all filtered
        </button>
        <button
          onClick={() =>
            act(
              () =>
                api("/leads/send-mail", "POST", {
                  ids: [...new Set((selected.size ? rows.filter((r) => selected.has(r.id)) : rows).map((r) => r.business_id))],
                }),
              selected.size
                ? "Mail preparation queued for selected businesses"
                : "Mail preparation queued for all filtered businesses",
            )
          }
          disabled={!rows.length}
        >
          Send mail to {selected.size ? "selected" : "all filtered"}
        </button>
        <button onClick={() => setShowImport(!showImport)}>Import contacts</button>
        <button
          onClick={() =>
            act(async () => {
              const r = await api("/finder/deduplicate", "POST", {});
              await load();
              return r;
            }, "Duplicate check completed; normalized contacts are unique")
          }
        >
          Remove duplicates
        </button>
        {["csv", "xlsx", "txt", "json"].map((f) => (
          <button
            key={f}
            onClick={() =>
              act(
                () =>
                  download(
                    "/finder/export",
                    {
                      format: f,
                      filter: {
                        search,
                        country,
                        industry,
                        scope,
                        ...(selected.size ? { ids: [...selected] } : {}),
                      },
                    },
                    `contacts-${scope}.${f}`,
                  ),
                "Export downloaded",
              )
            }
          >
            {f.toUpperCase()} ↓
          </button>
        ))}
      </div>
      {error && (
        <div role="status" className="banner">
          {error}
        </div>
      )}
      {showImport && (
        <section className="panel">
          <h3>Import public business contacts</h3>
          <p className="muted">
            Required columns: business, email, country, sourceUrl. Optional: website, city,
            industry, publicBusiness. Imports never grant consent. Up to 1,000 rows per import.
          </p>
          <select
            aria-label="Import format"
            value={format}
            onChange={(e) => setFormat(e.target.value)}
          >
            <option value="csv">CSV</option>
            <option value="json">JSON</option>
          </select>
          <input
            aria-label="Choose contact file"
            type="file"
            accept=".csv,.json"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (f) setImportText(await f.text());
            }}
          />
          <textarea
            aria-label="Import content"
            rows={8}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder="business,email,country,sourceUrl"
          />
          <button
            className="primary"
            onClick={() =>
              act(async () => {
                const r = await api("/finder/import", "POST", { text: importText, format });
                setError(`${r.created} businesses created; ${r.duplicate} duplicates excluded.`);
                setImportText("");
                await load();
              }, "Import finished")
            }
          >
            Import and deduplicate
          </button>
        </section>
      )}
      <section className="panel">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>
                  <input
                    aria-label="Select all displayed contacts"
                    type="checkbox"
                    checked={rows.length > 0 && rows.every((r) => selected.has(r.id))}
                    onChange={(e) =>
                      setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())
                    }
                  />
                </th>
                <th>Business / website</th>
                <th>Public email</th>
                <th>Country / industry</th>
                <th>Validation</th>
                <th>Eligibility</th>
                <th>Source</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <input
                      aria-label={`Select ${r.address}`}
                      type="checkbox"
                      checked={selected.has(r.id)}
                      onChange={(e) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(r.id);
                          else next.delete(r.id);
                          return next;
                        })
                      }
                    />
                  </td>
                  <td>
                    <button className="text business-link" onClick={() => select(r.business_id)}>
                      {r.name}
                    </button>
                    {r.website && (
                      <a href={r.website} target="_blank" rel="noreferrer">
                        {r.website.replace(/^https?:\/\//, "").slice(0, 40)} ↗
                      </a>
                    )}
                  </td>
                  <td>
                    <span>{r.address}</span>
                    <button
                      className="copy"
                      aria-label={`Copy ${r.address}`}
                      onClick={() => copy([r.address])}
                    >
                      Copy
                    </button>
                    {r.channel === "email" && (
                      <button
                        className="copy"
                        onClick={() =>
                          void act(
                            () => api(`/leads/${r.business_id}/send-mail`, "POST", {}),
                            "Email queued for sending checks",
                          )
                        }
                      >
                        Send mail
                      </button>
                    )}
                    {r.phone && (
                      <button
                        type="button"
                        className="copy"
                        onClick={() =>
                          select(r.business_id,"WhatsApp manual")
                        }
                      >
                        WhatsApp
                      </button>
                    )}
                  </td>
                  <td>
                    {r.country}
                    <small>{r.industry}</small>
                  </td>
                  <td>
                    <Badge good={r.validation?.mxStatus === "mx_present"}>
                      {r.validation?.mxStatus ?? "unchecked"}
                    </Badge>
                    <small>Mailbox unverified</small>
                  </td>
                  <td>
                    <Badge good={r.eligibility === "eligible"}>
                      {r.eligibility === "eligible" ? "Eligible" : "Research only"}
                    </Badge>
                    <small>{r.eligibilityReason}</small>
                  </td>
                  <td>
                    <a href={r.source_url} target="_blank" rel="noreferrer">
                      View source ↗
                    </a>
                    <small>{stamp(r.discovered_at)}</small>
                    {r.source_attribution && <small>{r.source_attribution}</small>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!rows.length && (
          <Empty
            text={
              scope === "eligible"
                ? "No contacts currently meet the documented consent, domain and provider requirements."
                : "No matching public business emails yet. Start discovery, research existing leads, or import a contact list."
            }
          />
        )}
        <p className="muted">
          Syntax and MX checks do not establish mailbox existence or consent. Research contacts are
          kept separate from contacts eligible for communication. Exports are capped at 10,000
          matching contacts.
        </p>
      </section>
      <section className="panel">
        <h3>Discovery history</h3>
        {history?.runs.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Search</th>
                  <th>Source</th>
                  <th>Status</th>
                  <th>Businesses discovered</th>
                  <th>Started</th>
                </tr>
              </thead>
              <tbody>
                {history.runs.map((r: any) => (
                  <tr key={r.id}>
                    <td>{r.query}</td>
                    <td>{r.source}</td>
                    <td>{r.state}</td>
                    <td>{r.businesses}</td>
                    <td>{stamp(r.created_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="Discovery runs will appear here." />
        )}
      </section>
    </>
  );
}
function NewLead({ act }: { act: any }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState({
    name: "",
    website: "",
    country: "",
    industry: "",
    sourceUrl: "",
    email: "",
  });
  return (
    <>
      <button onClick={() => setOpen(!open)}>{open ? "Close" : "＋ Add business"}</button>
      {open && (
        <form
          className="panel form-grid"
          onSubmit={(e) => {
            e.preventDefault();
            void act(async () => {
              await api("/leads", "POST", {
                name: value.name,
                website: value.website || null,
                country: value.country,
                industry: value.industry,
                source: "manual",
                sourceUrl: value.sourceUrl,
                contacts: value.email
                  ? [
                      {
                        channel: "email",
                        address: value.email,
                        sourceUrl: value.sourceUrl,
                        publicBusiness: true,
                      },
                    ]
                  : [],
              });
              setOpen(false);
            }, "Business added");
          }}
        >
          {Object.entries(value).map(([k, v]) => (
            <Field key={k} label={k}>
              <input
                value={v}
                required={["name", "country", "sourceUrl"].includes(k)}
                onChange={(e) => setValue({ ...value, [k]: e.target.value })}
              />
            </Field>
          ))}
          <button className="primary">Add business</button>
        </form>
      )}
    </>
  );
}
function OutreachCenter({state}:{state:any}) {
  const [channel,setChannel]=useState<"email"|"whatsapp">("email");
  return <><section className="intro"><div><p className="eyebrow">COMMUNICATION</p><h2>Research, review, communicate.</h2><p>Manual Compose opens your mail app or WhatsApp after eligibility checks. Review & Send submits your edited message through your provider. Autonomous delivery continues through the existing worker and follow-up system.</p><p>Agent mode: {state.settings.mode} · {state.settings.paused?"Paused":"Running"}. Consent, suppression, jurisdiction, live-operation and provider rules remain in force.</p></div></section><div className="tabs"><button className={channel==="email"?"active":""} onClick={()=>setChannel("email")}>Email outreach</button><button className={channel==="whatsapp"?"active":""} onClick={()=>setChannel("whatsapp")}>WhatsApp outreach</button></div><CommunicationWorkspace key={channel} channel={channel} state={state}/></>;
}
function LeadDetail({
  lead,
  state,
  act,
  close,
  initialTab="Research",
}: {
  lead: any;
  state: any;
  act: any;
  close: () => void;
  initialTab?:string;
}) {
  const [tab, setTab] = useState(initialTab);
  useEffect(()=>setTab(initialTab),[initialTab,lead.id]);
  const [notes, setNotes] = useState(lead.notes);
  const [timezone, setTimezone] = useState(lead.timezone ?? "");
  const replyDraft=useFormDraft(`reply:${lead.id}`,{body:""});
  const reply=replyDraft.value.body;
  const setReply=(body:string)=>replyDraft.set({body});
  const [contact, setContact] = useState(
    lead.contacts.find((c: any) => ["email", "whatsapp"].includes(c.channel))?.id ?? "",
  );
  const suggestedEvidence=lead.signals?.find((signal:any)=>signal.review_status!=="rejected"&&["service_request","inbound_inquiry"].includes(signal.kind));
  const savedConsent=lead.consents?.find((record:any)=>record.contact_id===contact);
  const evidenceDraft=useFormDraft(`evidence:${lead.id}`,{
    basis: savedConsent?.basis??"reviewed_business_contact",
    evidence: savedConsent?.evidence??suggestedEvidence?.evidence??"",
    evidenceUrl: savedConsent?.evidence_url??suggestedEvidence?.source_url??"",
    expiresAt: savedConsent?.expires_at??"",
  });
  const {value:consent,set:setConsent}=evidenceDraft;
  useEffect(()=>{
    if(evidenceDraft.loaded&&suggestedEvidence&&!consent.evidence&&!consent.evidenceUrl)setConsent({...consent,basis:"reviewed_business_contact",evidence:suggestedEvidence.evidence,evidenceUrl:suggestedEvidence.source_url});
  },[evidenceDraft.loaded,suggestedEvidence?.id]);
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("USD");
  const [reference, setReference] = useState("");
  const [meeting, setMeeting] = useState("");
  const update = (value: any) =>
    act(() => api(`/leads/${lead.id}`, "PATCH", value), "Business updated");
  return (
    <>
      <button className="text" onClick={close}>
        ← Back to workspace
      </button>
      <section className="detail-title">
        <div>
          <h2>{lead.name}</h2>
          <p>
            {lead.industry} · {lead.country} ·{" "}
            <Badge good={lead.score >= 70}>Score {lead.score}</Badge>
          </p>
          {lead.website && (
            <a href={lead.website} target="_blank" rel="noreferrer">
              {lead.website} ↗
            </a>
          )}
        </div>
        <div className="toolbar">
          <select
            aria-label="Update pipeline stage"
            value={lead.stage}
            onChange={(e) => update({ stage: e.target.value })}
          >
            {state.stages.map((x: string) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <button onClick={() => update({ takeover: !lead.takeover })}>
            {lead.takeover ? "Return to agent" : "Take over conversation"}
          </button>
        </div>
      </section>
      <div className="tabs">
        {[
          "Research",
          "Pricing & scope",
          "Contacts & eligibility",
          "WhatsApp manual",
          "Email",
          "Communication progress",
          "Conversation",
          "Proposals & results",
          "Notes",
        ].map((t) => (
          <button className={tab === t ? "active" : ""} key={t} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </div>
      {tab === "Pricing & scope" && <ProspectPricing lead={lead} state={state} act={act} />}
      {tab === "WhatsApp manual" && <CommunicationWorkspace channel="whatsapp" state={state} initialLead={lead}/>}
      {tab === "Email" && <CommunicationWorkspace channel="email" state={state} initialLead={lead}/>}
      {tab === "Communication progress" && <BusinessCommunication lead={lead} progress/>}
      {tab === "Research" && (
        <>
          <section className="panel">
            <h3>Opportunity</h3>
            <p>{lead.opportunity?.summary || "No opportunity report yet."}</p>
            <p>{lead.opportunity?.nextAction}</p>
            <button
              onClick={() =>
                act(() => api(`/leads/${lead.id}/research`, "POST", {}), "Research queued")
              }
            >
              Research again
            </button>
            <button
              onClick={() =>
                act(() => api(`/leads/${lead.id}/compose`, "POST", {}), "Message generation queued")
              }
            >
              Generate relevant pitch
            </button>
            <ul>
              {lead.score_reasons.map((x: string) => (
                <li key={x}>{x}</li>
              ))}
            </ul>
          </section>
          {lead.audits.map((a: any) => (
            <section className="panel" key={a.id}>
              <h3>
                Website audit <small>{stamp(a.created_at)}</small>
              </h3>
              {a.findings.map((f: any) => (
                <div className="finding" key={f.id}>
                  <Badge good={f.verified}>
                    {f.verified ? "Observed" : "Inferred / incomplete"}
                  </Badge>
                  <strong>{f.summary}</strong>
                  <p>{f.evidence}</p>
                  <a href={f.url} target="_blank" rel="noreferrer">
                    Source ↗
                  </a>
                </div>
              ))}
            </section>
          ))}
          <section className="panel">
            <h3>Buying intent</h3>
            {lead.signals.length ? (
              lead.signals.map((x: any) => (
                <div className="finding" key={x.id}>
                  <Badge good={x.verified}>
                    {x.verified ? "Dated public signal" : "Unverified recency"}
                  </Badge>
                  <p>{x.evidence}</p>
                  <a href={x.source_url} target="_blank" rel="noreferrer">
                    Source ↗
                  </a>
                  <small>{stamp(x.published_at)}</small>
                </div>
              ))
            ) : (
              <p className="muted">No dated buying signals verified.</p>
            )}
          </section>
        </>
      )}
      {tab === "Contacts & eligibility" && (
        <>
        <EvidenceReview lead={lead} act={act} onUse={signal=>setConsent({...consent,basis:"reviewed_business_contact",evidence:signal.evidence,evidenceUrl:signal.source_url})}/>
        <section className="panel">
          <h3>Public contacts & evidence</h3>
          {lead.contacts.map((c: any) => (
            <div className="finding" key={c.id}>
              <strong>
                {c.channel}: {c.address}
              </strong>
              <a href={c.source_url} target="_blank" rel="noreferrer">
                Public source ↗
              </a>
              <small>
                {c.validation?.mxStatus ?? "DNS unchecked"} · Public listing does not grant consent
              </small>
              {lead.consents
                .filter((x: any) => x.contact_id === c.id)
                .map((x: any) => (
                  <p key={x.id}>
                    {x.basis} · {x.evidence} · {stamp(x.recorded_at)} <a href={x.evidence_url} target="_blank" rel="noreferrer">Evidence source</a>
                  </p>
                ))}
            </div>
          ))}
          <Field label="Recipient">
            <select value={contact} onChange={(e) => setContact(e.target.value)}>
              {lead.contacts
                .filter((c: any) => ["email", "whatsapp"].includes(c.channel))
                .map((c: any) => (
                  <option value={c.id} key={c.id}>
                    {c.channel}: {c.address}
                  </option>
                ))}
            </select>
          </Field>
          <Field label="Recipient IANA timezone">
            <input
              placeholder="e.g. America/New_York or Africa/Lagos"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
            />
            <button onClick={() => update({ timezone })}>Save timezone</button>
          </Field>
          <h3>Record genuine communication eligibility</h3>
          <SaveIndicator form={evidenceDraft}/>
          {!evidenceDraft.loaded&&<p role="status">{evidenceDraft.error||"Loading saved evidence form…"}</p>}
          <fieldset disabled={!evidenceDraft.loaded} hidden={!evidenceDraft.loaded}>
          <p className="muted">
            Use evidence you actually hold. Resend and Brevo require opt-in; finding an address or a
            valid MX record is insufficient.
          </p>
          <Field label="Basis">
            <select
              value={consent.basis}
              onChange={(e) => setConsent({ ...consent, basis: e.target.value })}
            >
              <option value="explicit_opt_in">Explicit opt-in</option>
              <option value="reviewed_business_contact">
                Reviewed business contact (permitted provider only)
              </option>
              <option value="revoked">Revoked / opt-out</option>
            </select>
          </Field>
          <Field label="Evidence">
            <textarea
              value={consent.evidence}
              onChange={(e) => setConsent({ ...consent, evidence: e.target.value })}
            />
          </Field>
          <Field label="Evidence URL">
            <input
              type="url"
              value={consent.evidenceUrl}
              onChange={(e) => setConsent({ ...consent, evidenceUrl: e.target.value })}
            />
          </Field>
          <button
            className="primary"
            disabled={!contact||!evidenceDraft.loaded}
            onClick={() =>
              act(
                () =>
                  api("/consent", "POST", {
                    contactId: contact,
                    ...consent,
                    expiresAt: consent.expiresAt || null,
                  }),
                "Eligibility evidence recorded",
              )
            }
          >
            Record evidence
          </button>
          </fieldset>
        </section>
        </>
      )}
      {tab === "Conversation" && (
        <>
          <section className="panel">
            <div className="panel-title">
              <h3>Conversation history</h3>
              <Badge>{lead.takeover ? "Human takeover" : "Agent managed"}</Badge>
            </div>
            {lead.messages.length ? (
              lead.messages.map((m: any) => (
                <article className={`message ${m.direction}`} key={m.id}>
                  <div className="toolbar">
                    <Badge good={m.status === "sent" || m.status === "received"}>
                      {m.direction} · {m.status}
                    </Badge>
                    <small>{stamp(m.created_at)}</small>
                    {m.classification && <Badge>{m.classification}</Badge>}
                  </div>
                  <h4>{m.subject}</h4>
                  <pre>{m.body}</pre>
                  {m.blocked_reason && <p className="error">{m.blocked_reason}</p>}
                  {m.media && (
                    <p>
                      Media ID: {m.media.id} · {m.media.type}. Review through the official provider.
                    </p>
                  )}
                  {m.status === "draft" && (
                    <button
                      onClick={() =>
                        act(
                          () => api(`/messages/${m.id}/approve`, "POST", {}),
                          "Exact message approved; eligibility checks still apply",
                        )
                      }
                    >
                      Approve exact message
                    </button>
                  )}
                </article>
              ))
            ) : (
              <Empty text="No messages yet. Autonomous mode submits eligible messages without individual approval." />
            )}
          </section>
          <section className="panel">
            <h3>Write a reply</h3>
            <SaveIndicator form={replyDraft}/>
            {!replyDraft.loaded&&<p>Loading saved reply draft…</p>}
            <Field label="Contact">
              <select value={contact} onChange={(e) => setContact(e.target.value)}>
                {lead.contacts
                  .filter((c: any) => ["email", "whatsapp"].includes(c.channel))
                  .map((c: any) => (
                    <option key={c.id} value={c.id}>
                      {c.channel}: {c.address}
                    </option>
                  ))}
              </select>
            </Field>
            <textarea
              aria-label="Reply text"
              rows={7}
              value={reply}
              disabled={!replyDraft.loaded}
              onChange={(e) => setReply(e.target.value)}
            />
            <p className="muted">
              Manual messages use the same consent, suppression and channel checks. Release human
              takeover before sending.
            </p>
            <button
              className="primary"
              disabled={!contact || !reply.trim()||!replyDraft.loaded}
              onClick={() =>
                act(async () => {
                  await api(`/leads/${lead.id}/reply`, "POST", {
                    contactId: contact,
                    subject: `Re: Website question for ${lead.name}`,
                    text: reply,
                  });
                  setReply("");
                }, "Reply queued for sending checks")
              }
            >
              Queue reply →
            </button>
            <h4>Scheduled follow-ups</h4>
            {lead.followups.map((f: any) => (
              <p key={f.id}>
                Step {f.step} · {stamp(f.due_at)} · {f.status}
              </p>
            ))}
          </section>
        </>
      )}
      {tab === "Proposals & results" && (
        <>
          <section className="panel">
            <h3>Project proposals</h3>
            <p className="muted">
              Nonbinding discussion documents use verified evidence and your approved profile.
              Review any commitments personally.
            </p>
            <button
              onClick={() =>
                act(
                  () => api(`/leads/${lead.id}/proposals`, "POST", {}),
                  "Proposal generation queued",
                )
              }
            >
              Generate proposal
            </button>
            {lead.proposals.map((p: any) => (
              <p key={p.id}>
                <a href={`/api/proposals/${p.id}/pdf`}>
                  Download PDF - {stamp(p.created_at)} -{" "}
                  {p.binding ? "Approved quotation" : "Indicative"}
                </a>
                {!p.binding &&
                  p.content?.valuation?.min !== null &&
                  p.content?.valuation?.min !== undefined && (
                    <button
                      onClick={() => {
                        const amount = window.prompt(
                          `Approval amount in ${p.content.currency}; stored range ${p.content.valuation.min} to ${p.content.valuation.max}`,
                        );
                        if (
                          amount &&
                          window.confirm(
                            "Approve this binding quotation and its payment terms? Client acceptance is still required.",
                          )
                        )
                          void act(
                            () =>
                              api(`/proposals/${p.id}/approve`, "POST", {
                                confirmation: "APPROVE BINDING QUOTATION",
                                amount: Number(amount),
                                currency: p.content.currency,
                                paymentTermsConfirmed: true,
                              }),
                            "Quotation explicitly approved",
                          );
                      }}
                    >
                      Approve quotation and payment terms
                    </button>
                  )}
              </p>
            ))}
          </section>
          <section className="panel form-grid">
            <p className="muted">
              Use Pricing &amp; scope for currency-aware estimates and overrides.
            </p>
            <Field label="Meeting time">
              <input
                type="datetime-local"
                value={meeting}
                onChange={(e) => setMeeting(e.target.value)}
              />
              <button
                disabled={!meeting}
                onClick={() =>
                  act(
                    () =>
                      api(`/leads/${lead.id}/meetings`, "POST", {
                        startsAt: new Date(meeting).toISOString(),
                      }),
                    "Meeting recorded",
                  )
                }
              >
                Record confirmed meeting
              </button>
            </Field>
            <Field label="Payment received">
              <input
                type="number"
                min={0}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
              />
            </Field>
            <Field label="Currency">
              <input
                maxLength={3}
                value={currency}
                onChange={(e) => setCurrency(e.target.value.toUpperCase())}
              />
            </Field>
            <Field label="Payment reference">
              <input value={reference} onChange={(e) => setReference(e.target.value)} />
            </Field>
            <button
              disabled={!amount || !reference}
              onClick={() =>
                act(
                  () =>
                    api(`/leads/${lead.id}/revenue`, "POST", {
                      amount: Number(amount),
                      currency,
                      reference,
                    }),
                  "Confirmed payment recorded",
                )
              }
            >
              Record payment received
            </button>
          </section>
        </>
      )}
      {tab === "Notes" && (
        <section className="panel">
          <Field label="Private notes">
            <textarea rows={8} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </Field>
          <button className="primary" onClick={() => update({ notes })}>
            Save notes
          </button>
          <hr />
          <button
            className="danger"
            onClick={() => {
              if (
                window.confirm(
                  "Permanently delete this business and its conversations? A hashed suppression record remains to prevent recontact.",
                )
              )
                void act(async () => {
                  await api(`/leads/${lead.id}`, "DELETE");
                  close();
                }, "Business deleted");
            }}
          >
            Delete business and conversation data
          </button>
        </section>
      )}
    </>
  );
}
function Activity({ act }: { act: any }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let active = true;
    const load = () =>
      api("/activity")
        .then((d) => {
          if (active) setData(d);
        })
        .catch(() => {});
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, []);
  if (!data) return <p>Loading activity…</p>;
  return (
    <>
      <section className="panel">
        <h3>Worker queue</h3>
        {data.jobs.length ? (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Task</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>Scheduled</th>
                  <th>Result</th>
                </tr>
              </thead>
              <tbody>
                {data.jobs.map((j: any) => (
                  <tr key={j.id}>
                    <td>{j.kind}</td>
                    <td>{j.state}</td>
                    <td>{j.attempts}</td>
                    <td>{stamp(j.run_at)}</td>
                    <td>
                      {j.last_error}
                      {j.state === "dead" && (
                        <button
                          onClick={() =>
                            act(
                              () => api(`/jobs/${j.id}/retry`, "POST", {}),
                              "Job queued for retry",
                            )
                          }
                        >
                          Retry
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <Empty text="No pending jobs." />
        )}
      </section>
      <section className="panel">
        <h3>Live activity</h3>
        {data.activity.map((a: any) => (
          <div className="activity" key={a.id}>
            <time>{stamp(a.created_at)}</time>
            <Badge>{a.agent}</Badge>
            <span>{a.action}</span>
            <small>{Object.keys(a.details).length ? JSON.stringify(a.details) : ""}</small>
          </div>
        ))}
      </section>
    </>
  );
}
function Settings({ state, act }: { state: any; act: any }) {
  const settingsForm = useConfiguration<any>(state.settings,"/settings");
  const profileForm = useConfiguration<any>(state.profile,"/profile");
  const {value:s,set:setS} = settingsForm;
  const {value:p,set:setP} = profileForm;
  const [confirmation, setConfirmation] = useState("");
  const [integrations, setIntegrations] = useState(
    !!new URLSearchParams(location.search).get("gmail_setup"),
  );
  const [diagnostics, setDiagnostics] = useState(false);
  if (diagnostics)
    return (
      <>
        <div className="tabs">
          <button onClick={() => setDiagnostics(false)}>General settings</button>
          <button
            onClick={() => {
              setDiagnostics(false);
              setIntegrations(true);
            }}
          >
            Integrations
          </button>
          <button className="active">Diagnostics</button>
        </div>
        <Diagnostics />
      </>
    );
  if (integrations)
    return (
      <>
        <div className="tabs">
          <button onClick={() => setIntegrations(false)}>General settings</button>
          <button className="active">Integrations</button>
          <button onClick={() => setDiagnostics(true)}>Diagnostics</button>
        </div>
        <Integrations state={state} act={act} />
      </>
    );
  return (
    <>
      <div className="tabs">
        <button className="active">General settings</button>
        <button onClick={() => setIntegrations(true)}>Integrations</button>
        <button onClick={() => setDiagnostics(true)}>Diagnostics</button>
      </div>
      <OperationControls act={act} />
      <div className="two-col">
        <section className="panel">
          <h3>Developer knowledge base</h3>
          <SaveIndicator form={profileForm}/>
          <p className="muted">
            Only approved information from this profile is used in conversations.
          </p>
          {[
            ["name", "Developer name"],
            ["businessName", "Business name"],
            ["bio", "Professional biography"],
            ["postalAddress", "Business postal address"],
            ["availability", "Availability"],
            ["bookingUrl", "Meeting booking link"],
            ["github", "GitHub profile"],
            ["preferredProjects", "Preferred project types"],
            ["paymentPreferences", "Approved payment preferences"],
            ["caseStudies", "Case studies"],
            ["faq", "Frequently asked questions"],
          ].map(([key, label]) => (
            <Field label={label} key={key}>
              {["bio", "pricing", "caseStudies", "faq"].includes(key) ? (
                <textarea value={p[key]} onChange={(e) => setP({ ...p, [key]: e.target.value })} />
              ) : (
                <input value={p[key]} onChange={(e) => setP({ ...p, [key]: e.target.value })} />
              )}
            </Field>
          ))}
          {["skills", "services", "channels"].map((key) => (
            <Field key={key} label={`${key} · comma separated`}>
              <input
                defaultValue={p[key].join(", ")}
                onBlur={(e) => setP({ ...p, [key]: list(e.target.value) })}
              />
            </Field>
          ))}
          <p className="muted">Set minimum project budgets separately in Regional Pricing.</p>
          <JsonEditor
            label="Portfolio · approved title, URL and description"
            value={p.portfolio}
            onChange={(v) => setP({ ...p, portfolio: v })}
          />
          <button
            className="primary"
            onClick={() => act(profileForm.save, "Developer profile saved")}
          >
            Save profile
          </button>
        </section>
        <section className="panel">
          <h3>Operating mode & limits</h3>
          <SaveIndicator form={settingsForm}/>
          <Field label="Mode">
            <select value={s.mode} onChange={(e) => setS({ ...s, mode: e.target.value })}>
              <option value="research">Research · discover and qualify</option>
              <option value="approval">Approval · review each message</option>
              <option value="autonomous">Autonomous · automatically send eligible messages</option>
            </select>
          </Field>
          {["countries", "cities", "industries", "languages", "businessSizes"].map((key) => (
            <Field label={`${key} · comma separated`} key={key}>
              <input
                defaultValue={s[key].join(", ")}
                onBlur={(e) => setS({ ...s, [key]: list(e.target.value) })}
              />
            </Field>
          ))}
          {[
            ["dailyDiscovery", "Daily business discovery limit"],
            ["dailyAudits", "Daily audit limit"],
            ["dailyOutreach", "Daily sending limit · all channels"],
            ["dailyAiBudget", "Daily AI budget cap / USD"],
            ["dailyApiBudget", "Daily API budget cap / USD"],
            ["minScore", "Minimum lead score"],
            ["discoveryIntervalMinutes", "Discovery interval / minutes"],
            ["retentionDays", "Record retention / days"],
            ["groqRpm", "Groq requests per minute"],
            ["groqRpd", "Groq requests per day"],
            ["groqTpm", "Groq tokens per minute"],
            ["groqTpd", "Groq tokens per day"],
          ].map(([key, label]) => (
            <Field label={label} key={key}>
              <input
                type="number"
                min={0}
                step="any"
                value={s[key]}
                onChange={(e) => setS({ ...s, [key]: Number(e.target.value) })}
              />
            </Field>
          ))}
          <Field label="Routine model">
            <input value={s.model} onChange={(e) => setS({ ...s, model: e.target.value })} />
          </Field>
          <Field label="Reasoning model">
            <input
              value={s.conversationModel}
              onChange={(e) => setS({ ...s, conversationModel: e.target.value })}
            />
          </Field>
          <Field label="Follow-up days after initial message">
            <input
              defaultValue={s.followupDays.join(", ")}
              onBlur={(e) => setS({ ...s, followupDays: list(e.target.value).map(Number) })}
            />
          </Field>
          <JsonEditor
            label="Local business hours · start, end and weekday numbers"
            value={s.businessHours}
            onChange={(v) => setS({ ...s, businessHours: v })}
          />
          <button
            className="primary"
            onClick={() => act(settingsForm.save, "Operating settings saved")}
          >
            Save operating settings
          </button>
        </section>
      </div>
      <section className="panel">
        <h3>Provider connections</h3>
        <div className="provider-grid">
          {Object.entries(state.providers)
            .filter(([, v]) => typeof v === "boolean")
            .map(([key, v]) => (
              <div className="summary-line" key={key}>
                <span>{key}</span>
                <Badge good={!!v}>{v ? "Configured" : "Not configured"}</Badge>
              </div>
            ))}
        </div>
        <p className="muted">
          Provider secrets stay on the server. This installation reuses approved provider
          credentials from KodarAi's environment; client-agent environment values override them.
        </p>
        <Field label="Email provider">
          <select
            value={s.emailProvider}
            onChange={(e) => setS({ ...s, emailProvider: e.target.value })}
          >
            {["resend", "brevo", "gmail", "smtp"].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </Field>
        {[
          ["senderVerified", "Sending domain authenticated (SPF, DKIM, DMARC reviewed)"],
          ["monitoredMailbox", "Reply-To points to a real monitored mailbox"],
          ["emailPaused", "Pause email"],
          ["whatsappPaused", "Pause WhatsApp"],
          [
            "providerAllowsBusinessOutreach",
            "Selected SMTP provider explicitly permits reviewed business outreach",
          ],
        ].map(([key, label]) => (
          <label className="check" key={key}>
            <input
              type="checkbox"
              checked={s[key]}
              onChange={(e) => setS({ ...s, [key]: e.target.checked })}
            />
            {label}
          </label>
        ))}
        <Field label="Provider policy URL · required for reviewed business outreach">
          <input
            value={s.providerPolicyUrl}
            onChange={(e) => setS({ ...s, providerPolicyUrl: e.target.value })}
          />
        </Field>
        <p className="muted">
          Resend, Brevo and this Gmail adapter require recorded opt-in. Changing providers never
          overrides suppression or recipient preferences.
        </p>
        <button
          className="primary"
          onClick={() => act(settingsForm.save, "Channel settings saved")}
        >
          Save channels
        </button>
      </section>
      <section className="panel">
        <h3>Email Finder sources</h3>
        <Field label="Keywords · comma separated">
          <input
            defaultValue={s.finder.keywords.join(", ")}
            onBlur={(e) => setS({ ...s, finder: { ...s.finder, keywords: list(e.target.value) } })}
          />
        </Field>
        <Field label="Services to search · comma separated">
          <input
            defaultValue={s.finder.services.join(", ")}
            onBlur={(e) => setS({ ...s, finder: { ...s.finder, services: list(e.target.value) } })}
          />
        </Field>
        <label className="check">
          <input
            type="checkbox"
            checked={s.finder.searxngEnabled}
            onChange={(e) =>
              setS({ ...s, finder: { ...s.finder, searxngEnabled: e.target.checked } })
            }
          />
          Use a permitted SearXNG instance configured on the server
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={s.finder.osmEnabled}
            onChange={(e) => setS({ ...s, finder: { ...s.finder, osmEnabled: e.target.checked } })}
          />
          Use bounded OpenStreetMap queries under the instance policy
        </label>
        <JsonEditor
          label="OSM areas · country, city, south, west, north, east, tag (e.g. amenity=dentist)"
          value={s.finder.osmAreas}
          onChange={(v) => setS({ ...s, finder: { ...s.finder, osmAreas: v } })}
        />
        <JsonEditor
          label="Directory, job feed and KodarAi JSON sources · id, kind, url, termsAccepted, attribution"
          value={s.sources}
          onChange={(v) => setS({ ...s, sources: v })}
        />
        <button
          className="primary"
          onClick={() => act(settingsForm.save, "Sources saved")}
        >
          Save discovery sources
        </button>
      </section>
      <section className="panel">
        <h3>Jurisdiction & scoring policies</h3>
        <p className="muted">
          No country is enabled by default. Record a reviewed basis and policy note for each
          jurisdiction. Public contact information alone is insufficient.
        </p>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 12 }}>
          <button
            type="button"
            className="secondary"
            onClick={() => setS((current: any) => ({
              ...current,
              countryPolicies: structuredClone(recommendedPolicies.countryPolicies),
              timezones: structuredClone(recommendedPolicies.timezones),
              strategies: structuredClone(recommendedPolicies.strategies),
              weights: structuredClone(recommendedPolicies.weights),
            }))}
          >
            Load recommended defaults
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => setS((current: any) => {
              const countryPolicies = Object.fromEntries(policyCountries.map((country) => [country, {
                enabled: true,
                basis: current.countryPolicies?.[country]?.basis ?? "reviewed_business_contact",
                reviewNote: current.countryPolicies?.[country]?.reviewNote?.length >= 10
                  ? current.countryPolicies[country].reviewNote
                  : `Operator review required for ${country}; consent evidence and provider rules must be verified.`,
              }]));
              return {
                ...current,
                countries: [...new Set([...(current.countries ?? []), ...policyCountries])],
                countryPolicies: { ...(current.countryPolicies ?? {}), ...countryPolicies },
              };
            })}
          >
            Enable all countries
          </button>
        </div>
        <JsonEditor
          label="Country policies · country name → enabled, basis, reviewNote"
          value={s.countryPolicies}
          onChange={(v) => setS({ ...s, countryPolicies: v })}
        />
        <JsonEditor
          label="Recipient timezones · country or City, Country → IANA zone"
          value={s.timezones}
          onChange={(v) => setS({ ...s, timezones: v })}
        />
        <JsonEditor
          label="Regional discovery strategies - independent limits, targets, services and currencies"
          value={s.strategies}
          onChange={(v) => setS({ ...s, strategies: v })}
        />
        <JsonEditor
          label="Qualification weights"
          value={s.weights}
          onChange={(v) => setS({ ...s, weights: v })}
        />
        <button
          className="primary"
          onClick={() => act(settingsForm.save, "Policies saved")}
        >
          Save policies
        </button>
      </section>
      <section className="panel activation">
        <h3>Activate real autonomous communication</h3>
        <p>
          Complete your profile, sending domain, monitored mailbox and country policies first.
          Confirm live operation with the controls above. Autonomous mode sends eligible messages
          without individual draft approval.
        </p>
        <Field label="Type ACTIVATE ELIGIBLE OUTBOUND">
          <input
            value={confirmation}
            onChange={(e) => setConfirmation(e.target.value)}
            autoComplete="off"
          />
        </Field>
        <button
          className="primary"
          disabled={confirmation !== "ACTIVATE ELIGIBLE OUTBOUND"}
          onClick={() =>
            act(() => api("/activate", "POST", { confirmation }), "Eligible outbound activated")
          }
        >
          Activate eligible outbound
        </button>
      </section>
    </>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
