import { FormEvent, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Text,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { XAxisTickContentProps } from "recharts";
import type { Tables } from "./database.types";
import { routedHistory } from "./lib/routed-history";
import { hasSupabaseConfig, supabase } from "./lib/supabase";
import shopeeLogo from "./assets/shopee-logo.png";
import ReportAd from "./ReportAd";
import { consumeAdminTabLogin, prepareAdminTabLogin } from "./admin-tab-login";
import ProductSearch, { type SearchSuggestion } from "./ProductSearch";
import { isMobileVisitor, requestTrackedProductRecheck, requestUntrackedProduct } from "./public-collection-request";

const AdminArticles = lazy(() => import("./AdminArticles"));
const Articles = lazy(() => import("./Articles"));
const FirefoxExtension = lazy(() => import("./FirefoxExtension"));
const CommunityCollectorPage = lazy(() => import("./CommunityCollectorPage"));
const Watchlist = lazy(() => import("./Watchlist"));
const DatabaseOverview = lazy(() => import("./DatabaseOverview"));
const AdminHealth = lazy(() => import("./AdminHealth"));
const AdminCollector = lazy(() => import("./AdminCollector"));
const AdminStoreScanner = lazy(() => import("./AdminStoreScanner"));

type Product = Tables<"products"> & { collector_page_outcome?: string | null; total_sold?: number | null; review_count?: number | null; rating?: number | null };
function RecordedProductMetrics({ product }: { product: Product | null }) {
  const metricsRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const root = metricsRef.current;
    if (!root?.parentElement) return;
    const update = () => {
      const mobile = window.matchMedia("(max-width: 680px)").matches;
      const metrics = Array.from(root.querySelectorAll<HTMLElement>(".report-product-metric"));
      metrics.forEach(metric => metric.classList.remove("metric-new-line"));
      if (!mobile) return;
      for (const metric of metrics) {
        const range = document.createRange();
        range.setStart(root.parentElement!, 0);
        range.setEndBefore(metric);
        const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0);
        const previous = rects.at(-1);
        if (previous && metric.getBoundingClientRect().top > previous.top + 4) metric.classList.add("metric-new-line");
      }
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(root.parentElement);
    document.fonts?.ready.then(update);
    return () => observer.disconnect();
  }, [product]);
  const count = (value: number | null | undefined) => typeof value === "number" && Number.isFinite(value) && value >= 0;
  const metadata = product?.metadata;
  const approximateSold = metadata && typeof metadata === "object" && !Array.isArray(metadata) && metadata.sold_count_approximate === true && (product?.total_sold ?? 0) >= 1000 && (product?.total_sold ?? 0) % 1000 === 0;
  return <span ref={metricsRef}>
    {count(product?.total_sold) && <span className="report-product-metric"><span className="metric-separator">{"\u00a0· "}</span>{approximateSold ? `${new Intl.NumberFormat("en-PH", { notation: "compact", maximumFractionDigits: 2 }).format(product!.total_sold!)}+` : product!.total_sold!.toLocaleString("en-PH")} sold</span>}
    {count(product?.review_count) && <span className="report-product-metric"><span className="metric-separator">{"\u00a0· "}</span>{product!.review_count!.toLocaleString("en-PH")} reviews</span>}
    {typeof product?.rating === "number" && Number.isFinite(product.rating) && product.rating > 0 && product.rating <= 5 && <span className="report-product-metric" aria-label={`Rating ${product.rating} out of 5`}><span className="metric-separator">{"\u00a0· "}</span><span aria-hidden="true">★</span> {Number(product.rating.toFixed(2))} / 5</span>}
  </span>;
}

type Variation = Tables<"product_variations">;
type Observation = Tables<"price_observations">;
type RangeKey = "7D" | "30D" | "90D" | "ALL";
type DiscoverReport = Pick<Product, "id" | "name" | "external_shop_id" | "external_product_id">;

const UNTRACKED_DESKTOP_MESSAGE = "This product hasn't been tracked yet. Open it on a PC with the PriceTrack PH Chrome extension to record its first price and variations.";

class UntrackedProductError extends Error {
  constructor() {
    super(UNTRACKED_DESKTOP_MESSAGE);
    this.name = "UntrackedProductError";
  }
}

type ChartObservation = {
  price: number;
  timestamp: number;
  timeLabel: string;
};

type ChartPoint = {
  price: number;
  timestamp: number;
  label: string;
  fullDate: string;
  observations: ChartObservation[];
};

const peso = new Intl.NumberFormat("en-PH", {
  style: "currency",
  currency: "PHP",
  maximumFractionDigits: 0,
});

const MANILA_TIME_ZONE = "Asia/Manila";
const DAY_MS = 86_400_000;
const MANILA_UTC_OFFSET_MS = 8 * 60 * 60 * 1000;
const chartDateFormatter = new Intl.DateTimeFormat("en-PH", {
  month: "short",
  day: "numeric",
  timeZone: MANILA_TIME_ZONE,
});
const chartDateKeyFormatter = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: MANILA_TIME_ZONE,
});
const fullDateFormatter = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: MANILA_TIME_ZONE,
});
const dayDateFormatter = new Intl.DateTimeFormat("en-PH", {
  dateStyle: "medium",
  timeZone: MANILA_TIME_ZONE,
});
const chartTimeFormatter = new Intl.DateTimeFormat("en-PH", {
  hour: "numeric",
  minute: "2-digit",
  timeZone: MANILA_TIME_ZONE,
});

function manilaCalendarWindowStart(days: number, now = Date.now()) {
  const manilaNow = new Date(now + MANILA_UTC_OFFSET_MS);
  const startOfToday = Date.UTC(
    manilaNow.getUTCFullYear(),
    manilaNow.getUTCMonth(),
    manilaNow.getUTCDate(),
  ) - MANILA_UTC_OFFSET_MS;

  return startOfToday - (days - 1) * DAY_MS;
}

function chartDateLabel(value: string) {
  const date = new Date(value);
  const today = new Date();
  return chartDateKeyFormatter.format(date) === chartDateKeyFormatter.format(today)
    ? "Today"
    : chartDateFormatter.format(date);
}

function PriceHistoryXAxisTick({
  x,
  y,
  payload,
  index,
  visibleTicksCount,
  verticalAnchor,
}: XAxisTickContentProps) {
  const textAnchor = index === 0
    ? "start"
    : index === visibleTicksCount - 1
      ? "end"
      : "middle";

  return (
    <Text
      className="recharts-cartesian-axis-tick-value"
      x={x}
      y={y}
      fill="var(--report-muted)"
      fontSize={9}
      textAnchor={textAnchor}
      verticalAnchor={verticalAnchor}
    >
      {payload.value}
    </Text>
  );
}

function PriceHistoryTooltip({
  active,
  payload,
  variationName,
}: {
  active?: boolean;
  payload?: readonly { payload?: ChartPoint }[];
  variationName: string;
}) {
  if (!active || !payload?.length) return null;

  const point = payload[0]?.payload;
  if (!point) return null;

  const distinctPrices = new Set(point.observations.map((observation) => observation.price));
  const hasMultiplePrices = distinctPrices.size > 1;
  const singleTimeLabel = point.observations[0]?.timeLabel;

  return (
    <div className="recharts-default-tooltip daily-price-tooltip">
      <div className="daily-price-tooltip-date">
        {hasMultiplePrices || !singleTimeLabel
          ? point.fullDate
          : `${point.fullDate}, ${singleTimeLabel}`}
      </div>
      <div className="daily-price-tooltip-variation">
        {variationName} : {peso.format(point.price)}
      </div>
      {hasMultiplePrices && (
        <>
          <div className="daily-price-tooltip-divider" />
          <div className="daily-price-tooltip-observations">
            {point.observations.map((observation) => (
              <div
                key={`${observation.timestamp}-${observation.price}`}
                className="daily-price-tooltip-observation"
              >
                <span>{observation.timeLabel}</span>
                <span className="daily-price-tooltip-price">{peso.format(observation.price)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function parseShopeeUrl(value: string) {
  const url = new URL(value.trim());
  if (!/(^|\.)shopee\.ph$/i.test(url.hostname)) {
    throw new Error("Please paste a Shopee Philippines product link.");
  }
  const match =
    url.pathname.match(/-i\.(\d+)\.(\d+)/i) ||
    url.pathname.match(/\/product\/(\d+)\/(\d+)/i);
  if (!match) throw new Error("Could not find the Shopee shop and product IDs in that link.");
  return { shopId: match[1], productId: match[2] };
}

async function resolveShopeeUrl(value: string) {
  const trimmed = value.trim();
  const url = new URL(trimmed);
  const host = url.hostname.toLowerCase();

  if (/(^|\.)shopee\.ph$/i.test(host) && host !== "s.shopee.ph") {
    return parseShopeeUrl(trimmed);
  }

  if (host !== "s.shopee.ph" && host !== "ph.shp.ee") {
    throw new Error("Please paste a Shopee Philippines product link.");
  }

  const response = await fetch(`/api/resolve-shopee-link?url=${encodeURIComponent(trimmed)}`);
  const payload = await response.json().catch(() => ({})) as {
    shopId?: string;
    productId?: string;
    error?: string;
  };

  if (!response.ok || !payload.shopId || !payload.productId) {
    throw new Error(payload.error || "Could not resolve that Shopee short link.");
  }

  return { shopId: payload.shopId, productId: payload.productId };
}

async function resolveProductQuery(value: string) {
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return resolveShopeeUrl(trimmed);

  const response = await fetch(`/api/find-product-by-title?title=${encodeURIComponent(trimmed)}`, {
    headers: { Accept: "application/json" },
  });
  const payload = await response.json().catch(() => ({})) as {
    shopId?: string;
    productId?: string;
    error?: string;
  };

  if (!response.ok || !payload.shopId || !payload.productId) {
    throw new Error(payload.error || "No exact product title match found in the PriceTrack database.");
  }

  return { shopId: payload.shopId, productId: payload.productId };
}

function countOutboundClick(linkType: "shopee" | "affiliate") {
  if (sessionStorage.getItem("pricetrack-admin-health-token") || localStorage.getItem("pricetrack-exclude-own-link-clicks") === "true") return;
  void fetch("/api/site-settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ linkType }),
    keepalive: true,
  }).catch(() => {});
}

const SITE_ORIGIN = "https://pricetrackph.com";

function parseProductReportPath(pathname: string) {
  const match = pathname.match(/^\/product\/shopee\/(\d+)\/(\d+)\/?$/i);
  return match ? { shopId: match[1], productId: match[2] } : null;
}

function productReportPath(product: Product) {
  return `/product/shopee/${product.external_shop_id}/${product.external_product_id}`;
}

function setMetaContent(selector: string, attribute: "name" | "property", key: string, content: string | null) {
  let element = document.head.querySelector<HTMLMetaElement>(selector);
  if (!content) {
    element?.remove();
    return;
  }
  if (!element) {
    element = document.createElement("meta");
    element.setAttribute(attribute, key);
    document.head.append(element);
  }
  element.content = content;
}

function setCanonicalUrl(url: string) {
  let canonical = document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement("link");
    canonical.rel = "canonical";
    document.head.append(canonical);
  }
  canonical.href = url;
}

function applyProductMetadata(product: Product) {
  const path = productReportPath(product);
  const canonicalUrl = `${SITE_ORIGIN}${path}`;
  const title = `${product.name} Price History | PriceTrack PH`;
  const description = `View recorded Shopee Philippines price history, product variations and price changes for ${product.name} on PriceTrack PH.`;
  const imageUrl = safeHttpsUrl(product.image_url);

  document.title = title;
  setCanonicalUrl(canonicalUrl);
  setMetaContent('meta[name="description"]', "name", "description", description);
  setMetaContent('meta[property="og:type"]', "property", "og:type", "website");
  setMetaContent('meta[property="og:site_name"]', "property", "og:site_name", "PriceTrack PH");
  setMetaContent('meta[property="og:title"]', "property", "og:title", title);
  setMetaContent('meta[property="og:description"]', "property", "og:description", description);
  setMetaContent('meta[property="og:url"]', "property", "og:url", canonicalUrl);
  setMetaContent('meta[property="og:image"]', "property", "og:image", imageUrl);
  setMetaContent('meta[name="twitter:card"]', "name", "twitter:card", imageUrl ? "summary_large_image" : "summary");
  setMetaContent('meta[name="twitter:title"]', "name", "twitter:title", title);
  setMetaContent('meta[name="twitter:description"]', "name", "twitter:description", description);
  setMetaContent('meta[name="twitter:image"]', "name", "twitter:image", imageUrl);

  document.head.querySelector("#product-structured-data")?.remove();
}

function showPermanentProductUrl(product: Product, mode: "push" | "replace", variationId?: string | null) {
  const path = productReportPath(product);
  const url = variationId ? `${path}?variation=${encodeURIComponent(variationId)}` : path;
  if (mode === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
  applyProductMetadata(product);
}

function latestObservation(rows: Observation[], variationId: number) {
  return rows
    .filter((row) => row.variation_id === variationId)
    .sort((a, b) => Date.parse(b.observed_at) - Date.parse(a.observed_at))[0];
}

function safeHttpsUrl(value: unknown) {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function resolveAffiliateLink(product: Product | null) {
  if (!product) return null;

  const metadata = product.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const record = metadata as Record<string, unknown>;
    const affiliateCandidates = [
      record.affiliate_url,
      record.affiliateUrl,
      record.affiliate_link,
      record.affiliateLink,
    ];

    if (record.affiliate && typeof record.affiliate === "object" && !Array.isArray(record.affiliate)) {
      const affiliate = record.affiliate as Record<string, unknown>;
      affiliateCandidates.push(affiliate.url, affiliate.href, affiliate.link);
    }

    for (const candidate of affiliateCandidates) {
      const url = safeHttpsUrl(candidate);
      if (url) return url;
    }
  }

  return null;
}

function countPriceChanges(points: ChartPoint[]) {
  let changes = 0;
  for (let index = 1; index < points.length; index += 1) {
    if (points[index].price !== points[index - 1].price) changes += 1;
  }
  return changes;
}

function formatLastChecked(value: string | null | undefined) {
  if (!value) return null;
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;

  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (elapsedSeconds < 60) return "just now";

  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return `${minutes} min ago`;

  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr${hours === 1 ? "" : "s"} ago`;

  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} day${days === 1 ? "" : "s"} ago`;

  return fullDateFormatter.format(new Date(timestamp));
}

function priceStep(maxPrice: number) {
  if (maxPrice < 20) return 5;
  if (maxPrice < 50) return 10;
  if (maxPrice < 100) return 20;
  if (maxPrice < 500) return 50;
  if (maxPrice < 1000) return 100;
  if (maxPrice < 2500) return 250;
  if (maxPrice < 5000) return 500;
  if (maxPrice < 10000) return 1000;
  const magnitude = 10 ** Math.floor(Math.log10(maxPrice));
  return magnitude;
}

function roundedAxis(points: ChartPoint[]) {
  if (!points.length) return { domain: [0, 100] as [number, number], ticks: [0, 20, 40, 60, 80, 100] };

  const prices = points.map((point) => point.price);
  const low = Math.min(...prices);
  const high = Math.max(...prices);
  let step = priceStep(high);

  const calculateBounds = () => {
    const min = Math.max(0, Math.floor(low / step) * step - step);
    const max = Math.ceil(high / step) * step + step;
    return { min, max };
  };

  let bounds = calculateBounds();
  while ((bounds.max - bounds.min) / step + 1 > 7) {
    step *= 2;
    bounds = calculateBounds();
  }

  const ticks: number[] = [];
  for (let value = bounds.min; value <= bounds.max + step / 2; value += step) {
    ticks.push(value);
  }

  return { domain: [bounds.min, bounds.max] as [number, number], ticks };
}

function toRawChartPoints(rows: Observation[]) {
  return rows.map((row) => ({
    price: Number(row.price),
    timestamp: Date.parse(row.observed_at),
    label: chartDateLabel(row.observed_at),
    fullDate: fullDateFormatter.format(new Date(row.observed_at)),
    observations: [],
  }));
}

function toChartPoints(rows: Observation[]) {
  const grouped = new Map<string, Observation[]>();

  for (const row of rows) {
    const key = chartDateKeyFormatter.format(new Date(row.observed_at));
    const bucket = grouped.get(key);
    if (bucket) bucket.push(row);
    else grouped.set(key, [row]);
  }

  return Array.from(grouped.values())
    .map((dayRows) => {
      const sorted = [...dayRows].sort(
        (a, b) => Date.parse(a.observed_at) - Date.parse(b.observed_at),
      );
      const lowest = sorted.reduce((best, row) => (
        Number(row.price) < Number(best.price) ? row : best
      ));

      return {
        price: Number(lowest.price),
        timestamp: Date.parse(lowest.observed_at),
        label: chartDateLabel(lowest.observed_at),
        fullDate: dayDateFormatter.format(new Date(lowest.observed_at)),
        observations: sorted.map((row) => ({
          price: Number(row.price),
          timestamp: Date.parse(row.observed_at),
          timeLabel: chartTimeFormatter.format(new Date(row.observed_at)),
        })),
      };
    })
    .sort((a, b) => a.timestamp - b.timestamp);
}

function sharedProductUrl() {
  const params = new URLSearchParams(window.location.search);
  const directUrl = params.get("url")?.trim();
  if (directUrl) return directUrl;

  const sharedText = params.get("text")?.trim() || "";
  const urlFromText = sharedText.match(/https?:\/\/[^\s]+/i)?.[0];
  return urlFromText?.replace(/[),.;!?]+$/, "") || "";
}

function ReportApp() {
  const initialProductRoute = parseProductReportPath(window.location.pathname);
  const initialProductUrl = sharedProductUrl();
  const initialVariationId = new URLSearchParams(window.location.search).get("variation")?.trim() || null;
  const [query, setQuery] = useState(initialProductUrl);
  const [product, setProduct] = useState<Product | null>(null);
  const [watchlisted, setWatchlisted] = useState(false);
  useEffect(() => {
    if (!product) { setWatchlisted(false); return; }
    try {
      const entries = JSON.parse(localStorage.getItem("pricetrack-watchlist-v1") || "[]");
      setWatchlisted(Array.isArray(entries) && entries.some((entry) => entry?.id === product.id));
    } catch { setWatchlisted(false); }
  }, [product?.id]);
  const toggleWatchlist = () => {
    if (!product) return;
    try {
      const stored = JSON.parse(localStorage.getItem("pricetrack-watchlist-v1") || "[]");
      const entries: Array<{ id: Product["id"]; name: string; image_url: string | null; external_shop_id: string; external_product_id: string; added_at: string }> = Array.isArray(stored) ? stored : [];
      const alreadySaved = entries.some((entry) => entry?.id === product.id);
      const next = alreadySaved
        ? entries.filter((entry) => entry?.id !== product.id)
        : [{ id: product.id, name: product.name, image_url: product.image_url, external_shop_id: String(product.external_shop_id), external_product_id: String(product.external_product_id), added_at: new Date().toISOString() }, ...entries];
      localStorage.setItem("pricetrack-watchlist-v1", JSON.stringify(next));
      window.dispatchEvent(new Event("pricetrack-watchlist-changed"));
      setWatchlisted(!alreadySaved);
    } catch {
      window.alert("Unable to save Watchlist on this browser. Please enable site storage.");
    }
  };

  const [variations, setVariations] = useState<Variation[]>([]);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [selectedVariationId, setSelectedVariationId] = useState<number | null>(null);
  const [variationMenuOpen, setVariationMenuOpen] = useState(false);
  const variationButtonRef = useRef<HTMLButtonElement | null>(null);
  const variationPriceRef = useRef<HTMLSpanElement | null>(null);
  const variationPickerRef = useRef<HTMLDivElement | null>(null);
  const [variationPriceWrapped, setVariationPriceWrapped] = useState(false);
  const [variationPickerWidth, setVariationPickerWidth] = useState<number | undefined>(undefined);
  const [range, setRange] = useState<RangeKey>("30D");
  const [loading, setLoading] = useState(false);
  const [featuredLoading, setFeaturedLoading] = useState(true);
  const [hasSearched, setHasSearched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [queueNotice, setQueueNotice] = useState<string | null>(null);
  const [linkVisibility, setLinkVisibility] = useState({ shopeeLinkEnabled: true, affiliateLinkEnabled: true });
  const [discoverReports, setDiscoverReports] = useState<DiscoverReport[]>([]);

  useEffect(() => {
    if (initialProductRoute || initialProductUrl || !supabase) return;
    let active = true;
    const discovery = import.meta.env.VITE_PRICETRACK_DATABASE_ROUTING === "1"
      ? fetch("/api/find-product-by-title?catalog=1&mode=discover", { cache: "no-store" }).then(async response => {
        if (!response.ok) throw Error("Product discovery unavailable");
        return { data: await response.json() as DiscoverReport[], error: null };
      }).catch(() => ({ data: null, error: true }))
      : supabase.from("products")
      .select("id,name,external_shop_id,external_product_id")
      .eq("platform", "shopee")
      .eq("is_active", true)
      .not("price_drop_at", "is", null)
      .order("price_drop_at", { ascending: false })
      .limit(6);
    void Promise.resolve(discovery).then(({ data, error }) => {
        if (!error && active) setDiscoverReports(data ?? []);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/api/site-settings", { cache: "no-store", signal: controller.signal })
      .then((response) => response.ok ? response.json() : null)
      .then((settings) => {
        if (settings) setLinkVisibility({
          shopeeLinkEnabled: settings.shopeeLinkEnabled !== false,
          affiliateLinkEnabled: settings.affiliateLinkEnabled !== false,
        });
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  async function loadProduct(
    shopId: string,
    productId: string,
    requireHistory = false,
    preferredVariationId?: string | null,
  ) {
    if (!supabase) throw new Error("Supabase is not configured yet.");

    let found: Product;
    let modelRows: Tables<"product_variations">[];
    let history: Observation[] = [];
    const routed = await routedHistory(shopId, productId);
    if (routed) {
      ({ product: found, variations: modelRows, observations: history } = routed);
    } else {
      const { data: existing, error: productError } = await supabase
        .from("products")
        .select("*")
        .eq("platform", "shopee")
        .eq("external_shop_id", shopId)
        .eq("external_product_id", productId)
        .maybeSingle();

      if (productError) throw productError;
      if (!existing) throw new UntrackedProductError();
      found = existing;

      const { data: models, error: variationError } = await supabase
        .from("product_variations")
        .select("*")
        .eq("product_id", found.id)
        .order("name");

      if (variationError) throw variationError;
      const allModelRows = models ?? [];
      const realModelRows = allModelRows.filter(
        (item) => String(item.external_variation_id ?? "").trim().toLowerCase() !== "default",
      );
      modelRows = realModelRows.length ? realModelRows : allModelRows;
      const ids = modelRows.map((item) => item.id);

      if (ids.length) {
        const { data, error: observationError } = await supabase
          .from("price_observations")
          .select("*")
          .in("variation_id", ids)
          .order("observed_at", { ascending: true });
        if (observationError) throw observationError;
        history = data ?? [];
      }
    }

    if (requireHistory && (!modelRows.length || !history.length)) {
      throw new Error("Price recording is still being saved.");
    }

    const variationsWithLatest = modelRows
      .map((item) => ({ item, latest: latestObservation(history, item.id) }))
      .filter((entry) => entry.latest);

    const defaultVariation = variationsWithLatest
      .filter((entry) => entry.latest!.is_in_stock)
      .sort((a, b) => Number(a.latest!.price) - Number(b.latest!.price))[0]?.item
      ?? variationsWithLatest
        .sort((a, b) => Number(a.latest!.price) - Number(b.latest!.price))[0]?.item;
    const preferredVariation = preferredVariationId
      ? modelRows.find((item) => String(item.external_variation_id) === preferredVariationId)
      : null;

    setProduct(found);
    setVariations(modelRows);
    setObservations(history);
    setSelectedVariationId(preferredVariation?.id ?? defaultVariation?.id ?? modelRows[0]?.id ?? null);
    setVariationMenuOpen(false);
    return found;
  }

  useEffect(() => {
    let active = true;

    async function loadInitialProduct() {
      if (!supabase) {
        setFeaturedLoading(false);
        return;
      }

      try {
        if (initialProductRoute || initialProductUrl) {
          const ids = initialProductRoute ?? await resolveShopeeUrl(initialProductUrl);
          let lastError: unknown;
          const attempts = initialProductUrl ? 10 : 1;
          for (let attempt = 0; attempt < attempts && active; attempt += 1) {
            try {
              const found = await loadProduct(
                ids.shopId,
                ids.productId,
                Boolean(initialProductUrl),
                initialVariationId,
              );
              showPermanentProductUrl(found, "replace", initialVariationId);
              setQuery("");
              setHasSearched(true);
              return;
            } catch (cause) {
              lastError = cause;
              if (attempt < attempts - 1) await new Promise((resolve) => window.setTimeout(resolve, 1000));
            }
          }
          throw lastError;
        }

        const { data, error: featuredError } = import.meta.env.VITE_PRICETRACK_DATABASE_ROUTING === "1"
          ? await fetch("/api/find-product-by-title?catalog=1&mode=featured", { cache: "no-store" }).then(async response => {
            if (!response.ok) throw Error("Featured product unavailable");
            const rows = await response.json() as Array<{external_shop_id:string;external_product_id:string}>;
            return { data: rows[0] || null, error: null };
          })
          : await supabase
          .from("products")
          .select("external_shop_id,external_product_id")
          .eq("platform", "shopee")
          .order("last_seen_at", { ascending: false })
          .limit(1)
          .maybeSingle();

        if (featuredError) throw featuredError;
        if (data && active) {
          await loadProduct(data.external_shop_id, data.external_product_id);
        }
      } catch (cause) {
        console.error("Unable to load featured product", cause);
        if ((initialProductRoute || initialProductUrl) && active) {
          setHasSearched(true);
          setError(cause instanceof Error ? cause.message : "Unable to load this product.");
        }
      } finally {
        if (active) setFeaturedLoading(false);
      }
    }

    loadInitialProduct();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const reloadForHistoryNavigation = () => window.location.reload();
    window.addEventListener("popstate", reloadForHistoryNavigation);
    return () => window.removeEventListener("popstate", reloadForHistoryNavigation);
  }, []);

  async function selectSearchSuggestion(item: SearchSuggestion) {
    setQuery(item.name);
    setLoading(true);
    setError(null);
    setQueueNotice(null);
    try {
      const found = await loadProduct(item.external_shop_id, item.external_product_id);
      showPermanentProductUrl(found, "push");
      setHasSearched(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load this product.");
    } finally {
      setLoading(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setLoading(true);
    setError(null);
    setQueueNotice(null);
    try {
      const submittedLink = /^https?:\/\//i.test(query.trim());
      const ids = await resolveProductQuery(query);
      try {
        const found = await loadProduct(ids.shopId, ids.productId);
        showPermanentProductUrl(found, "push");
        setHasSearched(true);
        if (submittedLink) {
          try {
            setQueueNotice(await requestTrackedProductRecheck(ids));
          } catch (cause) {
            setQueueNotice(cause instanceof Error ? cause.message : "Unable to request another price check.");
          }
        }
      } catch (cause) {
        if (!(cause instanceof UntrackedProductError) || !submittedLink || !isMobileVisitor()) throw cause;
        setHasSearched(true);
        setError(await requestUntrackedProduct(ids));
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to load this product.");
    } finally {
      setLoading(false);
    }
  }

  const selectedVariation = variations.find((item) => item.id === selectedVariationId) ?? null;

  const latestByVariationId = useMemo(() => {
    const latest = new Map<number, Observation>();
    for (const row of observations) latest.set(row.variation_id, row);
    return latest;
  }, [observations]);

  const selectedLatestObservation = selectedVariationId == null
    ? null
    : latestByVariationId.get(selectedVariationId) ?? null;
  const selectedIsOutOfStock = selectedLatestObservation?.is_in_stock === false;
  const collectorOutcomeBadge = product?.collector_page_outcome === "unlisted" ? "UNLISTED"
    : product?.collector_page_outcome === "does_not_exist" ? "DOESN’T EXIST"
    : product?.collector_page_outcome === "page_error" ? "PAGE ERROR"
    : null;

  const allVariationRows = useMemo(() => {
    if (selectedVariationId == null) return [];
    return observations.filter((row) => row.variation_id === selectedVariationId);
  }, [observations, selectedVariationId]);

  const selectedHistory = useMemo(() => {
    const days = range === "ALL" ? null : Number(range.replace("D", ""));
    const windowStart = days == null ? null : manilaCalendarWindowStart(days);
    return allVariationRows.filter((row) => (
      windowStart == null || Date.parse(row.observed_at) >= windowStart
    ));
  }, [allVariationRows, range]);

  const chartData = useMemo(() => toChartPoints(selectedHistory), [selectedHistory]);
  const allVariationPoints = useMemo(() => toRawChartPoints(allVariationRows), [allVariationRows]);
  const reportVariationName = selectedVariation?.name ?? "Default";
  const hasMultipleVariations = variations.length > 1;

  useLayoutEffect(() => {
    const price = variationPriceRef.current;
    const picker = variationPickerRef.current;
    if (!price || !picker) return;
    const measure = () => setVariationPriceWrapped(
      window.matchMedia("(max-width: 680px)").matches
      && price.getBoundingClientRect().top >= picker.getBoundingClientRect().bottom + 2,
    );
    const observer = new ResizeObserver(measure);
    observer.observe(price.parentElement!);
    observer.observe(picker);
    window.addEventListener("resize", measure);
    measure();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [hasMultipleVariations, variationPickerWidth, selectedVariationId]);

  useLayoutEffect(() => {
    const button = variationButtonRef.current;
    if (!button || !variations.length) {
      setVariationPickerWidth(undefined);
      return;
    }

    let cancelled = false;

    const measureLongestVariation = () => {
      if (cancelled || !variationButtonRef.current) return;

      const currentButton = variationButtonRef.current;
      const styles = window.getComputedStyle(currentButton);
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) return;

      context.font = [
        styles.fontStyle,
        styles.fontVariant,
        styles.fontWeight,
        styles.fontSize,
        styles.fontFamily,
      ].join(" ");

      const letterSpacing = styles.letterSpacing === "normal"
        ? 0
        : Number.parseFloat(styles.letterSpacing) || 0;

      const longestTextWidth = variations.reduce((longest, variation) => {
        const latest = latestByVariationId.get(variation.id);
        const suffix = latest?.is_in_stock === false ? " — Out of stock" : "";
        const label = `${variation.name}${suffix}`;
        const measured = context.measureText(label).width
          + Math.max(0, label.length - 1) * letterSpacing;
        return Math.max(longest, measured);
      }, 0);

      const horizontalPadding = (Number.parseFloat(styles.paddingLeft) || 0)
        + (Number.parseFloat(styles.paddingRight) || 0);
      const horizontalBorders = (Number.parseFloat(styles.borderLeftWidth) || 0)
        + (Number.parseFloat(styles.borderRightWidth) || 0);
      const measuredWidth = Math.ceil(longestTextWidth + horizontalPadding + horizontalBorders);

      setVariationPickerWidth(Math.min(430, measuredWidth));
    };

    measureLongestVariation();
    void document.fonts.ready.then(measureLongestVariation);

    return () => {
      cancelled = true;
    };
  }, [variations, latestByVariationId]);

  const affiliateLink = linkVisibility.affiliateLinkEnabled ? resolveAffiliateLink(product) : null;
  const directShopeeLink = linkVisibility.shopeeLinkEnabled ? safeHttpsUrl(product?.product_url) : null;
  const priceChanges = countPriceChanges(allVariationPoints);
  const reportHasPriceHistory = Boolean(product && !error && priceChanges > 0);
  const lastCheckedLabel = formatLastChecked(product?.last_seen_at);
  const axis = useMemo(() => roundedAxis(chartData), [chartData]);

  const reportStats = useMemo(() => {
    if (!selectedHistory.length) return null;
    const prices = selectedHistory.map((row) => Number(row.price));
    const latest = Number(selectedHistory[selectedHistory.length - 1].price);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const average = prices.reduce((sum, price) => sum + price, 0) / prices.length;
    return {
      latest,
      low,
      high,
      average,
      observations: prices.length,
      aboveLow: Math.max(0, latest - low),
    };
  }, [selectedHistory]);

  const verdict = useMemo(() => {
    if (selectedLatestObservation?.is_in_stock === false) {
      return {
        label: "OUT OF STOCK",
        title: "Currently unavailable",
        detail: `Last listed price: ${peso.format(Number(selectedLatestObservation.price))}.`,
      };
    }
    if (!reportStats) return { label: "PRICE STATUS", title: "No history yet", detail: "Waiting for recorded observations." };
    if (reportStats.latest <= reportStats.low * 1.05) {
      return {
        label: "GOOD PRICE",
        title: "Near its lowest",
        detail: reportStats.aboveLow === 0
          ? "At the recorded low."
          : `${peso.format(reportStats.aboveLow)} above the recorded low.`,
      };
    }
    if (reportStats.latest <= reportStats.average) {
      return {
        label: "GOOD PRICE",
        title: "Below average",
        detail: `${peso.format(reportStats.average - reportStats.latest)} below the selected-period average.`,
      };
    }
    return {
      label: "CHECK PRICE",
      title: "Above average",
      detail: `${peso.format(reportStats.latest - reportStats.average)} above the selected-period average.`,
    };
  }, [reportStats, selectedLatestObservation]);

  const displayedPrice = selectedLatestObservation
    ? peso.format(Number(selectedLatestObservation.price))
    : reportStats
      ? peso.format(reportStats.latest)
      : "—";

  return (
    <div className="app-shell" id="top">
      <main>
        <section className="hero-band">
          <div className="hero-inner">
            <div className="eyebrow">— &nbsp; INDEPENDENT PRICE TRACKER</div>
            <h1>
              Know if the sale<br />
              is <em>really</em> a sale.
            </h1>
            <p>
              Paste any supported product link to see today&apos;s price, its recorded low and high, and
              how the price changed over time.
            </p>

            <ProductSearch query={query} loading={loading} onSubmit={handleSubmit}
              onChange={(value) => { setQuery(value); setError(null); }}
              onSelect={(item) => { void selectSearchSuggestion(item); }} />

            {hasSearched && !error && product && (
              <div className="found-status" role="status">
                Found {priceChanges} price change{priceChanges === 1 ? "" : "s"}.
              </div>
            )}
            {queueNotice && <div className="found-status" role="status">{queueNotice}</div>}

            <div className="trust-row" aria-label="PriceTrack promises">
              <span>✓ No sign-up needed</span>
              <span>✓ Public prices only</span>
              <span>✓ Transparent tracking</span>
            </div>

            {!hasSupabaseConfig && (
              <div className="notice">
                Local setup needed: add your Supabase publishable key to <code>.env.local</code>.
              </div>
            )}
            {error && <div className="error">{error}</div>}
          </div>
        </section>

        {reportHasPriceHistory && <ReportAd placement="top" />}

        <section className="report-section">
          <div className="section-label">DATABASE PRODUCT REPORT</div>

          {featuredLoading && !product ? (
            <div className="report-loading">Loading a recently tracked product…</div>
          ) : product ? (
            <div className="report-card">
              <div className="report-top">
                <div className="product-summary">
                  {product.image_url ? (
                    <img className="product-image" src={product.image_url} alt="" />
                  ) : (
                    <div className="product-image-fallback">P</div>
                  )}

                  <div className="product-details">
                    <div className="market-line">
                      <img className="shopee-mark" src={shopeeLogo} alt="Shopee" />
                      SHOPEE PH
                      <span
                        aria-hidden="true"
                        style={{
                          display: "inline-block",
                          width: 6,
                          height: 6,
                          margin: "0 7px",
                          borderRadius: "50%",
                          background: "#13c89a",
                          verticalAlign: "middle",
                          flex: "0 0 auto",
                        }}
                      />
                      {product.shop_name || "Shopee seller"}
                    </div>
                    <h2>{product.name}</h2>

                    {hasMultipleVariations ? (
                      <div className="variation-control">
                        <span className="variation-label">Variation:</span>
                        <div
                          ref={variationPickerRef}
                          className={`variation-picker${variationMenuOpen ? " open" : ""}`}
                          style={{ width: variationPickerWidth }}
                          onBlur={(event) => {
                            const nextTarget = event.relatedTarget;
                            if (!(nextTarget instanceof Node) || !event.currentTarget.contains(nextTarget)) {
                              setVariationMenuOpen(false);
                            }
                          }}
                        >
                          <button
                            ref={variationButtonRef}
                            type="button"
                            className="variation-picker-button"
                            aria-haspopup="listbox"
                            aria-expanded={variationMenuOpen}
                            onClick={() => setVariationMenuOpen((open) => !open)}
                          >
                            <span>
                              {selectedVariation?.name ?? "Choose variation"}
                              {selectedIsOutOfStock ? " — Out of stock" : ""}
                            </span>
                            <span className="variation-chevron" aria-hidden="true">⌄</span>
                          </button>

                          {variationMenuOpen && (
                            <div className="variation-menu" role="listbox" aria-label="Product variation">
                              {variations.map((variation) => {
                                const latest = latestByVariationId.get(variation.id);
                                const unavailable = latest?.is_in_stock === false;
                                const selected = variation.id === selectedVariationId;
                                return (
                                  <button
                                    key={variation.id}
                                    type="button"
                                    role="option"
                                    aria-selected={selected}
                                    className={`variation-option${selected ? " selected" : ""}`}
                                    onClick={() => {
                                      setSelectedVariationId(variation.id);
                                      setVariationMenuOpen(false);
                                    }}
                                  >
                                    <span className="variation-option-name">{variation.name}</span>
                                    {unavailable && <small>Out of stock</small>}
                                    {selected && <span className="variation-check" aria-hidden="true">✓</span>}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                        <span ref={variationPriceRef} className="report-price-context"><span aria-hidden="true" style={{ display: variationPriceWrapped ? "none" : undefined }}>· </span>Public listed price</span>
                      </div>
                    ) : (
                      <div className="variation-control single-listing-price">
                        <span className="report-price-context">Public listed price</span>
                      </div>
                    )}

                    <div className="current-price-row">
                      <strong>{displayedPrice}</strong>
                      <span className={`sample-badge live-badge${selectedIsOutOfStock ? " out-of-stock-badge" : ""}`}>
                        {collectorOutcomeBadge ?? (selectedIsOutOfStock ? "OUT OF STOCK" : "LIVE DATABASE")}
                      </span>
                    </div>
                    <p>
                      {priceChanges} recorded price change{priceChanges === 1 ? "" : "s"}
                      {lastCheckedLabel ? ` · Last checked ${lastCheckedLabel}` : ""}
                      <RecordedProductMetrics product={product} />
                    </p>
                  </div>
                </div>

                <div className={`price-verdict${selectedIsOutOfStock ? " out-of-stock" : ""}`}>
                  <span>{verdict.label}</span>
                  <strong>{verdict.title}</strong>
                  <p>{verdict.detail}</p>
                </div>
              </div>

              <div className="stats-grid">
                <div>
                  <span>LOWEST IN {range === "ALL" ? "HISTORY" : range}</span>
                  <strong className="green-value">{reportStats ? peso.format(reportStats.low) : "—"}</strong>
                  <small>Selected period</small>
                </div>
                <div>
                  <span>HIGHEST IN {range === "ALL" ? "HISTORY" : range}</span>
                  <strong>{reportStats ? peso.format(reportStats.high) : "—"}</strong>
                  <small>Selected period</small>
                </div>
                <div>
                  <span>AVERAGE PRICE</span>
                  <strong>{reportStats ? peso.format(reportStats.average) : "—"}</strong>
                  <small>{range === "ALL" ? "All recorded data" : `Last ${range.replace("D", "")} days`}</small>
                </div>
                <div>
                  <span>OBSERVATIONS</span>
                  <strong>{reportStats?.observations ?? 0}</strong>
                  <small>Verified records</small>
                </div>
              </div>

              <div className="history-panel">
                <div className="history-heading">
                  <div>
                    <h3>Price history</h3>
                    <p>
                      Public listed price · {hasMultipleVariations ? `${reportVariationName} variation` : "Single listing"}
                      {selectedIsOutOfStock ? " · Currently out of stock" : ""}
                    </p>
                  </div>
                  <div className="range-tabs" aria-label="Price history range">
                    {(["7D", "30D", "90D", "ALL"] as RangeKey[]).map((item) => (
                      <button
                        key={item}
                        type="button"
                        className={range === item ? "active" : ""}
                        onClick={() => setRange(item)}
                      >
                        {item}
                      </button>
                    ))}
                  </div>
                </div>

                {chartData.length ? (
                  <div className="chart-wrap">
                    <ResponsiveContainer width="100%" height={300}>
                      <AreaChart
                        accessibilityLayer={false}
                        data={chartData}
                        margin={{ top: 18, right: 24, bottom: 8, left: 6 }}
                      >
                        <CartesianGrid strokeDasharray="4 4" vertical={false} stroke="#e9eceb" />
                        <XAxis
                          dataKey="label"
                          tickMargin={12}
                          minTickGap={28}
                          interval="preserveStartEnd"
                          axisLine={false}
                          tickLine={false}
                          tick={(props) => (
                            <PriceHistoryXAxisTick {...(props as XAxisTickContentProps)} />
                          )}
                        />
                        <YAxis
                          width={72}
                          domain={axis.domain}
                          ticks={axis.ticks}
                          axisLine={false}
                          tickLine={false}
                          tickFormatter={(value) => `₱${Number(value).toLocaleString("en-PH")}`}
                          tick={{ fill: "#777887", fontSize: 12 }}
                        />
                        <Tooltip
                          cursor={false}
                          content={(props) => (
                            <PriceHistoryTooltip
                              active={props.active}
                              payload={props.payload as readonly { payload?: ChartPoint }[] | undefined}
                              variationName={reportVariationName}
                            />
                          )}
                        />
                        <Area
                          type="monotone"
                          dataKey="price"
                          isAnimationActive="auto"
                          animationBegin={0}
                          animationDuration={550}
                          animationEasing="ease-in-out"
                          animationMatchBy="index"
                          stroke="#13c89a"
                          strokeWidth={3}
                          fill="#13c89a"
                          fillOpacity={0.14}
                          dot={{ r: 3, fill: "#ffffff", stroke: "#13c89a", strokeWidth: 2 }}
                          activeDot={{ r: 5, fill: "#ffffff", stroke: "#13c89a", strokeWidth: 2 }}
                        />
                      </AreaChart>
                    </ResponsiveContainer>
                  </div>
                ) : (
                  <div className="empty-state">No observations for this variation in the selected range yet.</div>
                )}

                {product && <div className="report-actions-wrap">
                  <div className="report-actions">
                    <button type="button" className="track-price-button" onClick={toggleWatchlist} aria-pressed={watchlisted}>
                      {watchlisted ? "Saved to Watchlist" : "Add to Watchlist"}
                    </button>
                    {affiliateLink && (
                      <a
                        className="track-price-button"
                        href={affiliateLink}
                        onClick={() => countOutboundClick("affiliate")}
                        target="_blank"
                        rel="sponsored noopener noreferrer"
                      >
                        Affiliate link ↗
                      </a>
                    )}
                    {directShopeeLink && (
                      <a
                        className="shopee-outbound-button"
                        href={directShopeeLink}
                        onClick={() => countOutboundClick("shopee")}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        View on Shopee ↗
                      </a>
                    )}
                  </div>
                  <p className={affiliateLink ? "outbound-disclosure affiliate" : "outbound-disclosure"}>
                    {affiliateLink
                      ? directShopeeLink
                         ? "Affiliate purchases may support PriceTrack PH at no extra cost to you. You can also use the direct Shopee link."
                         : "Affiliate purchases may support PriceTrack PH at no extra cost to you."
                      : "This opens the original Shopee product page directly."}
                  </p>
                </div>}
              </div>
            </div>
          ) : error ? null : (
            <div className="report-loading">No tracked products are available yet.</div>
          )}
        </section>
        {!hasSearched && !initialProductRoute && discoverReports.length > 0 && (
          <section className="discover-reports" aria-labelledby="discover-reports-heading">
            <div className="section-label">RECORDED PRICE CHANGES</div>
            <h2 id="discover-reports-heading">Explore tracked products</h2>
            <p>These Shopee products have a recorded price drop. Open a report to compare its current listed price with earlier observations.</p>
            <div className="discover-reports-grid">
              {discoverReports.map((report) => (
                <a key={report.id} href={`/product/shopee/${report.external_shop_id}/${report.external_product_id}`}>
                  {report.name}<span aria-hidden="true"> ↗</span>
                </a>
              ))}
            </div>
          </section>
        )}
        {reportHasPriceHistory && <ReportAd />}
      </main>

      <footer>
        <strong>PriceTrack PH</strong>
        <span>Independent historical price observations from public marketplace pages.</span>
      </footer>
    </div>
  );
}

const adminPaths = new Set([
  "/database", "/admin", "/admin/health", "/admin/affiliate", "/admin/settings",
  "/admin/ads", "/admin/collector", "/admin/store-scanner", "/admin/articles",
]);
const normalizedPath = () => window.location.pathname.replace(/\/$/, "") || "/";

function App() {
  const [pathname, setPathname] = useState(() => {
    consumeAdminTabLogin();
    return normalizedPath();
  });
  const [collectorVisited, setCollectorVisited] = useState(() => normalizedPath() === "/admin/collector");
  useEffect(() => {
    const navigate = () => {
      const path = normalizedPath();
      if (path === "/admin/collector") setCollectorVisited(true);
      setPathname(path);
    };
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
      const url = new URL(link.href, window.location.href);
      if (!adminPaths.has(normalizedPath()) || url.origin !== window.location.origin || !adminPaths.has(url.pathname.replace(/\/$/, ""))) return;
      event.preventDefault();
      if (url.href !== window.location.href) window.history.pushState(null, "", url);
      navigate();
      window.scrollTo({ top: 0, behavior: "instant" });
    };
    const prepareNewTab = (event: MouseEvent) => {
      if (event.type !== "contextmenu" && event.button !== 1 && !event.ctrlKey && !event.metaKey && !event.shiftKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (link && adminPaths.has(normalizedPath())) prepareAdminTabLogin(link);
    };
    document.addEventListener("pointerdown", prepareNewTab);
    document.addEventListener("contextmenu", prepareNewTab);
    document.addEventListener("click", onClick);
    window.addEventListener("popstate", navigate);
    return () => {
      document.removeEventListener("pointerdown", prepareNewTab);
      document.removeEventListener("contextmenu", prepareNewTab);
      document.removeEventListener("click", onClick);
      window.removeEventListener("popstate", navigate);
    };
  }, []);
  useEffect(() => {
    if (adminPaths.has(pathname)) {
      document.body.classList.add("admin-page-active");
      const nav = document.querySelector(".site-nav");
      if (!nav) return;
      const publicLinks = Array.from(nav.childNodes);
      const activePath = pathname === "/admin/ads" ? "/admin/settings" : pathname;
      const links = [
        ["Health", "/admin/health"],
        ["Articles", "/admin/articles"],
        ["Affiliate", "/admin/affiliate"],
        ["Collector", "/admin/collector"],
        ["Database", "/database"],
        ["Store Scanner", "/admin/store-scanner"],
        ["Settings", "/admin/settings"],
      ].map(([title, href]) => {
        const link = document.createElement("a");
        link.textContent = title;
        link.href = href;
        if (href === activePath) link.setAttribute("aria-current", "page");
        return link;
      });
      nav.replaceChildren(...links);
      return () => { nav.replaceChildren(...publicLinks); };
    }
    const link = document.querySelector<HTMLAnchorElement>("[data-articles-link]");
    if (link) {
      link.href = "/articles";
      link.style.display = "";
    }
  }, [pathname]);
  if (pathname === "/articles" || pathname.startsWith("/articles/")) return <Suspense fallback={<main>Loading articles…</main>}><Articles slug={pathname === "/articles" ? undefined : pathname.slice(10)} /></Suspense>;
  if (pathname === "/mobile-extensions" || pathname === "/firefox") return <Suspense fallback={<main>Loading mobile extension setup…</main>}><FirefoxExtension /></Suspense>;
  if (pathname === "/collector") return <Suspense fallback={<main>Loading collector…</main>}><CommunityCollectorPage /></Suspense>;
  if (pathname === "/watchlist") return <Suspense fallback={<main>Loading Watchlist…</main>}><Watchlist /></Suspense>;
  if (adminPaths.has(pathname)) {
    const collectorVisible = pathname === "/admin/collector";
    const fallback = <main className="health-page"><div className="health-shell">Loading admin page…</div></main>;
    return <>
      {pathname === "/database" && <style>{".extension-section, .trust-section, .support-section { display: none; }"}</style>}
      <div hidden={!collectorVisible}>
        <Suspense fallback={fallback}>
          {collectorVisited ? <AdminCollector visible={collectorVisible} /> : null}
        </Suspense>
      </div>
      <Suspense fallback={fallback}>
        {pathname === "/database" ? <DatabaseOverview /> : pathname === "/admin/articles" ? <AdminArticles /> : pathname === "/admin/store-scanner" ? <AdminStoreScanner /> :
          !collectorVisible ? <AdminHealth view={pathname === "/admin" ? "login" : pathname === "/admin/affiliate" ? "affiliate" : pathname === "/admin/settings" || pathname === "/admin/ads" ? "settings" : "health"} /> : null}
      </Suspense>
    </>;
  }
  return <ReportApp />;
}

export default App;
