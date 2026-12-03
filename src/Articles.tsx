import { useEffect, useState } from "react";
import ArticleView, { type Article } from "./ArticleView";
import "./articles.css";
function ArticleLikes({ slug }: { slug: string }) {
  const [stats, setStats] = useState<{ likes: number; liked: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function record(liked: boolean | null, signal?: AbortSignal) {
    const key = "ptph-article-browser";
    const browser = localStorage.getItem(key) || crypto.randomUUID();
    localStorage.setItem(key, browser);
    const response = await fetch("/api/articles", { method: "POST", signal,
      headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slug, browser, liked }) });
    if (!response.ok) throw new Error("Article interaction failed");
    setStats(await response.json());
    setError(false);
  }
  useEffect(() => {
    const controller = new AbortController();
    record(null, controller.signal).catch(() => { if (!controller.signal.aborted) setError(true); });
    return () => controller.abort();
  }, [slug]);
  return <div className="article-reactions"><button type="button" aria-label={error && !stats ? "Retry loading likes" : `Like article${stats ? ` (${stats.likes} likes)` : ""}`} aria-pressed={stats?.liked ?? false} disabled={busy || (!stats && !error)}
    onClick={async () => { setBusy(true); try { await record(stats ? !stats.liked : null); } catch { setError(true); } finally { setBusy(false); } }}>
    {error && !stats ? "Retry loading likes" : <><span aria-hidden="true">{stats?.liked ? "♥" : "♡"}</span><span>{stats?.likes}</span></>}</button>
    {error && <small role="status"> Likes unavailable. Try again.</small>}</div>;
}
export default function Articles({ slug }: { slug?: string }) {
  const [articles, setArticles] = useState<Article[]>([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    fetch(`/api/articles${slug ? `?slug=${encodeURIComponent(slug)}` : ""}`, {
      signal: controller.signal,
    })
      .then(async (r) => {
        if (!r.ok)
          throw new Error(
            r.status === 404
              ? "Article not found."
              : "Unable to load articles. Please try again.",
          );
        return r.json();
      })
      .then((data) => setArticles(data.articles))
      .catch((e) => {
        if (e.name !== "AbortError") setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [slug]);
  useEffect(() => {
    document.title =
      slug && articles[0]
        ? `${articles[0].title} | PriceTrack PH`
        : "Articles | PriceTrack PH";
  }, [slug, articles]);
  return (
    <main className="public-articles-page"><div className="articles-shell public-articles-shell">

      <header className="public-articles-heading"><span>PRICETRACK PH ARTICLES</span>{slug ? <h2><a className="articles-heading-link" href="/articles">Articles</a></h2> : <h1><a className="articles-heading-link" href="/articles">Articles</a></h1>}{!slug && <p>News, guides and updates</p>}</header>
      {loading ? (
        <p role="status">Loading articles…</p>
      ) : error ? (
        <p role="alert">{error}</p>
      ) : slug ? (
        articles[0] && <ArticleView article={articles[0]}><ArticleLikes key={slug} slug={slug} /></ArticleView>
      ) : (
        <>
          <div className="articles-list">
            {articles.map((a) => (
              <a
                className="article-card"
                key={a.id}
                href={`/articles/${a.slug}`}
              >
                {a.cover_url && <img src={a.cover_url} alt="" loading="lazy" />}
                <h2>{a.title}</h2>
                <p>{a.excerpt}</p>
                <span>
                  {a.published_at &&
                    new Date(a.published_at).toLocaleDateString("en-PH")}
                </span>
              </a>
            ))}
          </div>
          {!articles.length && <p>No articles published yet.</p>}
        </>
      )}
    </div></main>
  );
}
