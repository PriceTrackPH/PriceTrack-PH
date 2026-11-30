import { useEffect, useState } from "react";
import "./database-overview.css";

type Database = {
  database_id: string; assigned: number; product_limit: number; reserved_slots: number;
  accepts_new: boolean; capacity_available: boolean; status: string; project: string | null; lastCheck: string | null; sizeBytes: number | null; variationCount: number | null;
};
type Snapshot = { databases: Database[]; checkedAt: string };
const number = (value: number) => value.toLocaleString("en-PH");
const databaseName = (id: string) => "Database #" + id.slice(2);
const time = (value: string) => new Date(value).toLocaleString("en-PH", { timeZone: "Asia/Manila", dateStyle: "medium", timeStyle: "short" });
const available = (db: Database) => Math.max(0, db.product_limit - db.reserved_slots - db.assigned);

export default function DatabaseOverview() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [login, setLogin] = useState(false);
  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const token = sessionStorage.getItem("pricetrack-admin-health-token");
      if (!token) { setLogin(true); return; }
      const res = await fetch("/api/admin-health?database=1", { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
      if (res.status === 401) { setSnapshot(null); setLogin(true); return; }
      if (!res.ok) throw Error("Unable to load database information.");
      setSnapshot(await res.json());
    } catch { setError("Unable to load database information. Please refresh."); }
    finally { setLoading(false); }
  }
  useEffect(() => { void refresh(); }, []);
  const eligible = snapshot?.databases.filter(db => db.accepts_new && db.capacity_available && available(db) > 0) || [];
  return <main className="health-page"><div className="health-shell db-overview">
    <div className="health-heading"><div><span className="health-kicker">PRIVATE ADMIN</span><h1>Supabase databases</h1>
    {snapshot && <p>Updated <time dateTime={snapshot.checkedAt}>{time(snapshot.checkedAt)}</time></p>}</div>
    </div>
    {login && <p><a href="/admin">Sign in to the admin dashboard</a> to view database information.</p>}
    {error && <div role="alert">{error} {!snapshot && <button type="button" className="db-refresh" onClick={refresh} disabled={loading}><span aria-hidden="true">↻</span> {loading ? "Refreshing…" : "Refresh"}</button>}</div>}
    {snapshot && <><section className="db-summary"><div>Total assigned products<strong>{number(snapshot.databases.reduce((n, row) => n + row.assigned, 0))}</strong></div>
    <div>New product routing<strong>{eligible.map(row => databaseName(row.database_id)).join(" → ") || "Closed"}</strong></div><button type="button" className="db-refresh" onClick={refresh} disabled={loading}><span aria-hidden="true">↻</span> {loading ? "Refreshing…" : "Refresh"}</button></section>
    <div className="db-grid">{snapshot.databases.map(db => <article className="db-card" key={db.database_id}>
      <header><h2>{databaseName(db.database_id)}</h2><span className="db-status" data-connected={db.status === "Connected"}>{db.status}</span></header>
      <p><strong>{number(db.assigned)}</strong> / {number(db.product_limit)} products</p>
      <progress value={db.assigned} max={db.product_limit} aria-label={db.database_id + " capacity used"} />
      <dl><dt>Database size</dt><dd>{db.sizeBytes == null ? '—' : (db.sizeBytes / 1048576).toLocaleString('en-PH', {minimumFractionDigits: 1, maximumFractionDigits: 1}) + ' MiB'}</dd><dt>Total variations</dt><dd>{db.variationCount == null ? '—' : number(db.variationCount)}</dd><dt>Slots remaining</dt><dd>{number(available(db))}</dd><dt>Reserved slots</dt><dd>{number(db.reserved_slots)}</dd>
      <dt>New assignments</dt><dd>{eligible[0] === db ? "First in line" : eligible.includes(db) ? "Rollover" : "Closed"}</dd>
      <dt style={{ whiteSpace: "nowrap" }}>Last check</dt><dd>{db.lastCheck ? <time dateTime={db.lastCheck}>{time(db.lastCheck)}</time> : "—"}</dd></dl>
      {db.project && <a href={"https://supabase.com/dashboard/project/" + encodeURIComponent(db.project)} target="_blank" rel="noreferrer">Open Supabase project ↗</a>}
    </article>)}</div></>}
  </div></main>;
}
