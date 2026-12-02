import { createHash } from "node:crypto";
import { articleRequest, validSlug, publishedArticles } from "./articles.js";
export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method === "POST") {
    const { browser, slug, liked = null } = req.body || {};
    if (!validSlug(slug) || typeof browser !== "string" || !/^[a-f0-9-]{36}$/.test(browser) || (liked !== null && typeof liked !== "boolean"))
      return res.status(400).json({ error: "Invalid article interaction" });
    try {
      const result = await articleRequest("rpc/article_engagement", {
        method: "POST", body: JSON.stringify({ p_slug: slug, p_browser: createHash("sha256").update(browser).digest("hex"), p_liked: liked })
      });
      return res.status(200).json(result);
    } catch { return res.status(503).json({ error: "Unable to load likes" }); }
  }
  if (req.method !== "GET")
    return res.status(405).json({ error: "Method not allowed" });
  try {
    const slug =
      typeof req.query?.slug === "string" ? req.query.slug : undefined;
    const articles = await publishedArticles(slug);
    if (slug && !articles.length)
      return res.status(404).json({ error: "Article not found" });
    return res.status(200).json({ articles });
  } catch {
    return res
      .status(503)
      .json({ error: "Unable to load articles. Please try again." });
  }
}
