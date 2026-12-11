import crypto from "node:crypto";

function send(res, status, body) {
  res.status(status).setHeader("Cache-Control", "no-store").json(body);
}

function secretsMatch(actual, expected) {
  if (!actual || !expected) return false;
  const actualBytes = Buffer.from(actual);
  const expectedBytes = Buffer.from(expected);
  return actualBytes.length === expectedBytes.length && crypto.timingSafeEqual(actualBytes, expectedBytes);
}

function adminHeaders(secret, extra = {}) {
  const headers = { apikey: secret, ...extra };
  if (secret.startsWith("ey")) headers.Authorization = `Bearer ${secret}`;
  return headers;
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "PATCH" && req.method !== "POST") {
    return send(res, 405, { error: "Method not allowed" });
  }

  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!supabaseUrl || !secret) return send(res, 503, { error: "Site settings are not configured" });

  const publisherId = String(process.env.ADSENSE_PUBLISHER_ID || "").trim();
  const reportSlotId = String(process.env.ADSENSE_REPORT_SLOT_ID || "").trim();
  const topSlotId = String(process.env.ADSENSE_TOP_SLOT_ID || "").trim();
  const configured = /^ca-pub-\d+$/.test(publisherId) && /^\d+$/.test(reportSlotId);
  const topSlotConfigured = /^ca-pub-\d+$/.test(publisherId) && /^\d+$/.test(topSlotId);
  const headers = adminHeaders(secret, { "Content-Type": "application/json" });

  try {
    if (req.method === "POST") {
      const clickToken = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (secretsMatch(clickToken, process.env.ADMIN_HEALTH_TOKEN || "")) {
        return send(res, 200, { recorded: false });
      }
      const linkType = req.body?.linkType;
      if (linkType !== "shopee" && linkType !== "affiliate") {
        return send(res, 400, { error: "Invalid link type" });
      }
      const origin = req.headers.origin;
      if (origin) {
        let sameOrigin = false;
        try { sameOrigin = new URL(origin).host === req.headers.host; } catch {}
        if (!sameOrigin) return send(res, 403, { error: "Invalid origin" });
      }
      const clickResponse = await fetch(`${supabaseUrl}/rest/v1/rpc/increment_outbound_link_click`, {
        method: "POST", headers, body: JSON.stringify({ p_link_type: linkType }),
      });
      if (!clickResponse.ok) throw new Error(`click_update_${clickResponse.status}`);
      return send(res, 200, { recorded: true });
    }

    const settingKeys = {
      gcashQrEnabled: "gcash_qr_enabled",
      mayaQrEnabled: "maya_qr_enabled",
      bankQrEnabled: "bank_qr_enabled",
      trustSectionEnabled: "trust_section_enabled",
      adsEnabled: "ads_enabled",
      vacationMode: "vacation_mode",
      shopeeLinkEnabled: "shopee_link_enabled",
      affiliateLinkEnabled: "affiliate_link_enabled",
    };

    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila" }).format(new Date());
    const dayPrefix = "vacation_day_";

    if (req.method === "PATCH") {
      const expectedToken = process.env.ADMIN_HEALTH_TOKEN || "";
      const suppliedToken = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
      if (!secretsMatch(suppliedToken, expectedToken)) return send(res, 401, { error: "Unauthorized" });

      let key, value;
      if (Object.hasOwn(req.body || {}, "dayOff")) {
        const { dayOff, scheduled } = req.body;
        const parsed = new Date(dayOff + "T00:00:00Z");
        if (typeof dayOff !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dayOff) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== dayOff || dayOff < today || typeof scheduled !== "boolean") {
          return send(res, 400, { error: "Choose today or a future date in Philippine time." });
        }
        key = dayPrefix + dayOff;
        value = scheduled;
      } else {
      const changes = Object.entries(settingKeys).filter(([field]) => Object.prototype.hasOwnProperty.call(req.body || {}, field));
      if (changes.length !== 1 || typeof req.body[changes[0][0]] !== "boolean") {
        return send(res, 400, { error: "Supply one boolean setting" });
      }
      const [field, settingKey] = changes[0];
      key = settingKey;
      value = req.body[field];
      }
      const updateResponse = await fetch(`${supabaseUrl}/rest/v1/site_settings?on_conflict=key`, {
        method: "POST",
        headers: { ...headers, Prefer: "resolution=merge-duplicates,return=representation" },
        body: JSON.stringify({ key, boolean_value: value, updated_at: new Date().toISOString() }),
      });
      if (!updateResponse.ok) throw new Error(`settings_update_${updateResponse.status}`);
    }

    const response = await fetch(`${supabaseUrl}/rest/v1/site_settings?key=in.(gcash_qr_enabled,maya_qr_enabled,bank_qr_enabled,trust_section_enabled,ads_enabled,shopee_link_enabled,affiliate_link_enabled,vacation_mode,${dayPrefix}${today})&select=key,boolean_value,updated_at`, { headers });
    if (!response.ok) throw new Error(`settings_read_${response.status}`);
    const rows = await response.json();
    const byKey = Object.fromEntries(rows.map((row) => [row.key, row]));
    const requestedEnabled = byKey.ads_enabled?.boolean_value === true;

    let linkClickCounts, daysOff;
    const suppliedToken = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
    if (secretsMatch(suppliedToken, process.env.ADMIN_HEALTH_TOKEN || "")) {
      const [datesResponse, clicksResponse] = await Promise.all([
        fetch(`${supabaseUrl}/rest/v1/site_settings?key=gte.${dayPrefix}${today}&key=lt.vacation_day_z&boolean_value=eq.true&select=key&order=key.asc`, { headers }),
        fetch(`${supabaseUrl}/rest/v1/outbound_link_click_counts?select=link_type,click_count`, { headers }),
      ]);
      if (!datesResponse.ok) throw new Error("vacation_dates_read");
      daysOff = (await datesResponse.json()).map(row => row.key).filter(key => key?.startsWith(dayPrefix)).map(key => key.slice(dayPrefix.length));
      if (!clicksResponse.ok) throw new Error(`clicks_read_${clicksResponse.status}`);
      const clicks = await clicksResponse.json();
      linkClickCounts = Object.fromEntries(clicks.map((row) => [row.link_type, row.click_count]));
    }

    return send(res, 200, {
      ...(linkClickCounts ? { linkClickCounts, daysOff, manualVacation: byKey.vacation_mode?.boolean_value === true } : {}),
      adsEnabled: requestedEnabled && configured,
      vacationMode: byKey.vacation_mode?.boolean_value === true || byKey[dayPrefix + today]?.boolean_value === true,
      requestedEnabled,
      gcashQrEnabled: byKey.gcash_qr_enabled?.boolean_value !== false,
      mayaQrEnabled: byKey.maya_qr_enabled?.boolean_value !== false,
      bankQrEnabled: byKey.bank_qr_enabled?.boolean_value !== false,
      trustSectionEnabled: byKey.trust_section_enabled?.boolean_value !== false,
      shopeeLinkEnabled: byKey.shopee_link_enabled?.boolean_value !== false,
      affiliateLinkEnabled: byKey.affiliate_link_enabled?.boolean_value !== false,
      configured,
      publisherId: configured ? publisherId : null,
      reportSlotId: configured ? reportSlotId : null,
      topSlotId: topSlotConfigured ? topSlotId : null,
      updatedAt: byKey.ads_enabled?.updated_at || null,
    });
  } catch (error) {
    console.error("Site settings request failed", error);
    return send(res, 502, { error: "Unable to load site settings" });
  }
}
