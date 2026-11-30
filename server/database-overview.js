import { databaseConfig, serviceHeaders } from "./product-owner.js";

async function read(url, headers, options = {}) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(8000), ...options });
  if (!response.ok) throw new Error("Database query failed");
  return response;
}

export async function databaseOverview(primary, headers) {
  const settings = await (await read(primary + "/rest/v1/product_databases?select=database_id,accepts_new,capacity_available,product_limit,reserved_slots", headers)).json();
  const contacts = await (await read(primary + "/rest/v1/admin_database_contacts?select=database_id,email", headers)).json();
  const emails = new Map(contacts.map(contact => [contact.database_id, contact.email]));
  settings.sort((a, b) => Number(a.database_id.slice(2)) - Number(b.database_id.slice(2)));
  const databases = await Promise.all(settings.map(async row => {
    const owner = row.database_id;
    const count = await read(primary + "/rest/v1/product_database_directory?select=database_id&database_id=eq." + encodeURIComponent(owner), { ...headers, Prefer: "count=exact", Range: "0-0" });
    const total = count.headers.get("content-range")?.split("/")[1];
    if (!total || !/^\d+$/.test(total)) throw new Error("Missing product count");
    const email = emails.get(owner) || process.env[`SUPABASE_${owner.toUpperCase()}_EMAIL`]?.trim() || null;
    const result = { ...row, email, assigned: Number(total), status: "Unconfigured", project: null, lastCheck: null, sizeBytes: null, mainSizeBytes: null, variationCount: null };
    let config;
    try { config = databaseConfig(process.env, owner); } catch { return result; }
    result.project = new URL(config.url).hostname.split(".")[0];
    try {
      const response = await read(config.url + "/rest/v1/product_daily_checks?select=checked_at&order=checked_at.desc&limit=1", serviceHeaders(config.secret));
      result.lastCheck = (await response.json())[0]?.checked_at || null;
      result.status = "Connected";
    } catch { result.status = "Check failed"; }
    try {
      const response = await read(config.url + "/rest/v1/rpc/admin_database_size_breakdown", serviceHeaders(config.secret));
      const { main, total } = await response.json();
      if (Number.isSafeInteger(main) && Number.isSafeInteger(total) && main >= 0 && total >= main) {
        result.sizeBytes = total;
        result.mainSizeBytes = main;
      }
    } catch { /* Keep other metrics available if the size query fails. */ }
    try {
      const response = await read(config.url + "/rest/v1/product_variations?select=id&limit=1",
        { ...serviceHeaders(config.secret), Prefer: "count=exact" }, { method: "HEAD" });
      const total = response.headers.get("content-range")?.split("/")[1];
      if (total && /^\d+$/.test(total)) result.variationCount = Number(total);
    } catch { /* Other metrics remain available when counting fails. */ }
    return result;
  }));
  return { databases, checkedAt: new Date().toISOString() };
}
