import React, { useEffect, useState } from "react";
import { api } from "./api";
const stamp = (value: any) => (value ? new Date(value).toLocaleString() : "—");
const mb = (value: any) =>
  value === null || value === undefined
    ? "Unavailable"
    : `${(Number(value) / 1048576).toFixed(1)} MB`;
export function Diagnostics() {
  const [data, setData] = useState<any>(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = () =>
      api("/diagnostics")
        .then((d) => {
          if (active) {
            setData(d);
            setError("");
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    void load();
    const timer = setInterval(() => void load(), 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  if (!data)
    return (
      <section className="panel">
        <h2>Worker diagnostics</h2>
        <p>{error || "Loading authenticated diagnostics…"}</p>
      </section>
    );
  return (
    <>
      <section className="panel">
        <h2>Worker & container diagnostics</h2>
        {error && <p role="alert">{error}</p>}
        <p>{data.note}</p>
        <p>
          Current deployment: <code>{data.deployment}</code> · concurrency {data.concurrency}.
          Public /health exposes no diagnostic details.
        </p>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Worker / instance</th>
                <th>State</th>
                <th>Last heartbeat</th>
                <th>Active jobs</th>
                <th>Restarts</th>
                <th>Recent error</th>
              </tr>
            </thead>
            <tbody>
              {data.workers.map((w: any) => (
                <tr key={w.id}>
                  <td>
                    <code>{w.id.slice(0, 8)}</code>
                    <small>
                      {w.service_key === data.service
                        ? "This service"
                        : "Other / historical service"}{" "}
                      · {w.instance_key}
                    </small>
                  </td>
                  <td>{w.healthy ? "Healthy" : w.status}</td>
                  <td>
                    {stamp(w.heartbeat)}
                    <small>
                      Started {stamp(w.started_at)}
                      {w.stopped_at ? ` · retired/stopped ${stamp(w.stopped_at)}` : ""}
                    </small>
                  </td>
                  <td>{w.active_jobs}</td>
                  <td>{w.restart_count}</td>
                  <td>
                    {w.last_error ?? "None"}
                    <small>{stamp(w.last_error_at)}</small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel">
        <h3>Memory and supervisor</h3>
        <p>
          Container current: {mb(data.memory.containerBytes)} · peak:{" "}
          {mb(data.memory.containerPeakBytes)} · limit: {mb(data.memory.containerLimitBytes)} · Node
          RSS: {mb(data.memory.nodeRssBytes)}.
        </p>
        <p>
          Recorded cgroup OOM kills: {data.memory.oomEvents?.oom_kill ?? "Unavailable"}. A process
          restart alone is not evidence of OOM.
        </p>
        {data.supervisor?.components?.map((c: any) => (
          <p key={c.name}>
            {c.name}: {c.state}, restarts {c.restarts}; last exit{" "}
            {c.lastExit
              ? `${c.lastExit.reason} at ${stamp(c.lastExit.at)}${c.lastExit.expected ? " (expected shutdown)" : ""}`
              : "none"}
          </p>
        ))}
        {!data.supervisor && (
          <p>Supervisor status file unavailable (expected for local npm development).</p>
        )}
      </section>
      <section className="panel">
        <h3>Active jobs</h3>
        {data.activeJobs.map((j: any) => (
          <p key={j.id}>
            <code>{j.id}</code> · {j.kind} · attempt {j.attempts} · lease until{" "}
            {stamp(j.lease_until)}
          </p>
        ))}
        {!data.activeJobs.length && <p>No jobs running.</p>}
        <h3>Incidents & recoveries</h3>
        {data.incidents.map((i: any) => (
          <p key={i.id}>
            {i.message}
            <small>
              {stamp(i.started_at)} ·{" "}
              {i.recovered_at ? `Recovered ${stamp(i.recovered_at)}` : "Open incident"}
            </small>
          </p>
        ))}
        {!data.incidents.length && <p>No recorded incidents for this service.</p>}
        <h3>Ambiguous outbound submissions</h3>
        <p>These remain held for manual reconciliation and are never automatically retried.</p>
        {data.ambiguousSubmissions.map((m: any) => (
          <p key={m.id}>
            {m.channel} · {m.provider} · {m.id}
            <small>{m.blocked_reason}</small>
          </p>
        ))}
        <h3>Recent job errors</h3>
        {data.recentErrors.map((j: any) => (
          <p key={j.id}>
            {j.kind} · {j.state}
            <small>{j.last_error}</small>
          </p>
        ))}
      </section>
    </>
  );
}
