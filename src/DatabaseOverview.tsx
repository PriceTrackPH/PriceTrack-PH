import { useEffect, useState } from "react";
import "./database-overview.css";

type Database = {
  statsFetchedAt?: string;
  database_id: string; email?: string | null; assigned: number; product_limit: number; reserved_slots: number;
  accepts_new: boolean; capacity_available: boolean; status: string; project: string | null; lastCheck: string | null; mainSizeBytes: number | null; sizeBytes: number | null; variationCount: number | null;
};
type Snapshot = { totalAssigned?: number; databases: Database[]; checkedAt: string };
const number = (value: number) => value.toLocaleString("en-PH");
const databaseName = (id: string) => "Database #" + id.slice(2);
const time = (value: string) => new Date(value).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" });
const available = (db: Database) => Math.max(0, db.product_limit - db.reserved_slots - db.assigned);

function DatabaseSize({ db }: { db: Database }) {
  const total = db.sizeBytes;
  const main = db.mainSizeBytes;
  if (total == null || main == null) return <>—</>;
  const mb = (bytes: number) => (bytes / 1_000_000).toFixed(1);
  const explanation = [
    `Main database: ${mb(main)} MB`,
    `Other PostgreSQL databases: +${mb(total - main)} MB`,
    `Combined: ${mb(total)} MB (${number(Math.round(total / 1_000_000))} MB rounded)`,
    "Current database storage used by this project."
  ].join("\n");
  return <span title={explanation} tabIndex={0} aria-label={explanation} style={{ cursor: "help" }}>{number(Math.round(total / 1_000_000))} MB</span>;
}

function TotalStorage({ databases }: { databases: Database[] }) {
  const projects = databases.filter(db => db.project);
  const capacityBytes = projects.length * 500_000_000;
  const complete = projects.length > 0 && projects.every(db => db.sizeBytes != null && db.status === "Connected");
  const usedBytes = projects.reduce((sum, db) => sum + (db.sizeBytes ?? 0), 0);
  return <>
    <div className="db-summary-storage">
      <span>Total storage</span>
      <strong>{complete ? (100 * usedBytes / capacityBytes).toFixed(1) + "%" : "Unavailable"}</strong>
    </div>
    {complete && <div className="db-storage-meter">
      <progress value={Math.min(usedBytes, capacityBytes)} max={capacityBytes} aria-label="Total storage used" />
      <small>{number(Math.round(usedBytes / 1_000_000))} MB / {number(capacityBytes / 1_000_000)} MB</small>
    </div>}
  </>;
}

export default function DatabaseOverview() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [login, setLogin] = useState(false);
  const [editing, setEditing] = useState("");
  const [limitInput, setLimitInput] = useState("");
  const [saving, setSaving] = useState(false);
  const [limitError, setLimitError] = useState("");
  async function saveLimit() {
    setSaving(true);
    setLimitError("");
    try {
      const token = sessionStorage.getItem("pricetrack-admin-health-token");
      const response = await fetch("/api/admin-health?database=1", {
        method: "POST",
        headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify({ databaseId: editing, limit: Number(limitInput) })
      });
      if (response.status === 401) { setSnapshot(null); setLogin(true); return; }
      if (!response.ok) throw Error();
      setEditing("");
      await refresh();
    } catch { setLimitError("Could not save the product limit. Try again."); }
    finally { setSaving(false); }
  }
  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const token = sessionStorage.getItem("pricetrack-admin-health-token");
      if (!token) { setSnapshot(null); setLogin(true); return; }
      const res = await fetch("/api/admin-health?database=1", { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
      if (res.status === 401) { setSnapshot(null); setLogin(true); return; }
      if (!res.ok) throw Error("Unable to load database information.");
      const incoming: Snapshot = await res.json();
      setLogin(false);
      setSnapshot(previous => ({
        ...incoming,
        totalAssigned: incoming.databases.reduce((sum, db) => sum + db.assigned, 0),
        databases: incoming.databases.map(db => {
          if (!db.project) return db;
          if (db.status === "Connected" && db.sizeBytes != null && db.variationCount != null) {
            return { ...db, statsFetchedAt: incoming.checkedAt };
          }
          const cached = previous?.databases.find(row =>
            row.database_id === db.database_id && row.project === db.project && row.statsFetchedAt
          );
          return { ...(cached ?? db), status: "Refresh incomplete" };
        })
      }));
    } catch { setError("Unable to load database information. Please refresh."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);
  return <main className="health-page"><div className="health-shell db-overview">
    <div className="health-heading"><div><span className="health-kicker">PRIVATE ADMIN</span><h1>Supabase databases</h1>
    {snapshot && <p>Updated <time dateTime={snapshot.checkedAt}>{time(snapshot.checkedAt)}</time></p>}</div>
    </div>
    {login && <p><a href="/admin">Sign in to the admin dashboard</a> to view database information.</p>}
    {error && <div role="alert">{error} {!snapshot && <button type="button" className="db-refresh" onClick={refresh} disabled={loading}><span aria-hidden="true">↻</span> {loading ? "Refreshing…" : "Refresh"}</button>}</div>}
    {snapshot && <><section className="db-summary"><div>Total products<strong className="db-product-count">{number(snapshot.totalAssigned ?? 0)}</strong></div>
    <TotalStorage databases={snapshot.databases} />
    <button type="button" className="db-refresh" onClick={refresh} disabled={loading}><span aria-hidden="true">↻</span> {loading ? "Refreshing…" : "Refresh"}</button></section>
    <div className="db-grid">{snapshot.databases.map(db => <article className="db-card" key={db.database_id}>
      <header><h2>{databaseName(db.database_id)}</h2><span className="db-status" data-connected={db.status === "Connected"}>{db.status}</span></header>
      {db.project && (error || db.status === "Refresh incomplete") && <p role="status">
        {error ? "Refresh failed." : "Some stats could not be refreshed."} {db.statsFetchedAt
          ? <>Showing counts from <time dateTime={db.statsFetchedAt}>{time(db.statsFetchedAt)}</time>.</>
          : "Only available stats are shown."}
      </p>}
      <p><strong>{number(db.assigned)}</strong> / {number(db.product_limit)} products</p>
      <progress value={db.assigned} max={db.product_limit} aria-label={db.database_id + " capacity used"} />
      <dl><dt>Email</dt><dd style={{ overflowWrap: "anywhere" }}>{db.email || '—'}</dd><dt>Database size</dt><dd><DatabaseSize db={db} /></dd><dt>Total variations</dt><dd>{db.variationCount == null ? '—' : number(db.variationCount)}</dd><dt>Slots remaining</dt><dd>{number(available(db))}</dd>
      <dt style={{ whiteSpace: "nowrap" }}>Last check</dt><dd>{db.lastCheck ? <time dateTime={db.lastCheck}>{time(db.lastCheck)}</time> : "—"}</dd></dl>
      <div className="db-card-actions">
        {db.project && <a href={"https://supabase.com/dashboard/project/" + encodeURIComponent(db.project)} target="_blank" rel="noreferrer">Open Supabase project ↗</a>}
        <div className="db-settings-anchor" onBlur={event => {
          if (!saving && editing === db.database_id && !event.currentTarget.contains(event.relatedTarget)) setEditing("");
        }} onKeyDown={event => {
          if (!saving && event.key === "Escape") {
            setEditing("");
            event.currentTarget.querySelector("button")?.focus();
          }
        }}>
      <button className="db-settings-gear" type="button" aria-label={"Settings for " + databaseName(db.database_id)} aria-expanded={editing === db.database_id}
        disabled={saving || !db.project} onClick={() => {
          setEditing(editing === db.database_id ? "" : db.database_id);
          setLimitInput(String(db.product_limit));
          setLimitError("");
        }}>⚙</button>
      {editing === db.database_id && <form aria-label={"Product limit for " + databaseName(db.database_id)} onSubmit={event => { event.preventDefault(); void saveLimit(); }}>
        <label>Product limit <input type="number" min={1} max={15000} step={1} required autoFocus disabled={saving}
          value={limitInput} onChange={event => setLimitInput(event.target.value)} /></label>
        <button type="submit" disabled={saving}>{saving ? "Saving…" : "Save limit"}</button>
        <button type="button" disabled={saving} onClick={() => setEditing("")}>Cancel</button>
        {limitError && <p role="alert">{limitError}</p>}
      </form>}
        </div>
      </div>
    </article>)}</div></>}
  </div></main>;
}
