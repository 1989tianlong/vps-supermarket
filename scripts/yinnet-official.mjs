/**
 * YINNET 官网公开分类页读取与校正。
 *
 * 仅只读公开分类页；低并发、带超时和有限重试。
 * 解析逻辑与校正逻辑拆开，校正函数为纯函数，便于离线单测降级路径。
 */
import {
  cleanYinnetSpecSummary,
  YINNET_PROVIDER_NAME,
} from "../lib/yinnet-normalize.mjs";

export const YINNET_OFFICIAL_BASE = "https://www.yin-net.com";

export const YINNET_CATEGORIES = [
  "isp-vps",
  "sgvps",
  "jpvsp-vps",
  "hkisp",
  "twvps",
  "myisp-vps",
  "vnvps",
  "vps",
  "frisp",
  "krisp",
  "ukisp",
  "deisp",
  "esispe",
  "isp",
  "sgwlj",
];

const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_RETRIES = 2;
const DEFAULT_CONCURRENCY = 2;

function decodeHtmlEntities(input) {
  return String(input ?? "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const n = Number.parseInt(dec, 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : _;
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function stripTags(html) {
  return decodeHtmlEntities(
    String(html ?? "")
      .replace(/<br\s*\/?>/gi, " ")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function getClassTokens(tag) {
  const m = tag.match(
    /\bclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i,
  );
  return (m?.[1] ?? m?.[2] ?? m?.[3] ?? "")
    .split(/\s+/)
    .filter(Boolean);
}

/** 查找所有带指定 class token 的指定标签（支持同名标签嵌套）。 */
function findElementsByClass(html, tagName, className) {
  const tag = tagName.toLowerCase();
  const openRe = new RegExp(`<${tag}\\b[^>]*>`, "gi");
  const results = [];
  let searchFrom = 0;

  while (searchFrom < html.length) {
    openRe.lastIndex = searchFrom;
    let open;
    let foundOpen = null;
    while ((open = openRe.exec(html))) {
      if (getClassTokens(open[0]).includes(className)) {
        foundOpen = open;
        break;
      }
    }
    if (!foundOpen) break;

    const start = foundOpen.index;
    const innerStart = openRe.lastIndex;
    const scanRe = new RegExp(`<\\/?${tag}\\b[^>]*>`, "gi");
    scanRe.lastIndex = innerStart;
    let depth = 1;
    let t;
    let matched = false;
    while ((t = scanRe.exec(html))) {
      if (/^<\//.test(t[0])) depth--;
      else if (!/\/>$/.test(t[0])) depth++;
      if (depth === 0) {
        results.push({
          outer: html.slice(start, t.index + t[0].length),
          inner: html.slice(innerStart, t.index),
          index: start,
        });
        searchFrom = t.index + t[0].length;
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }
  return results;
}

function findFirstByClass(html, tagName, className) {
  return findElementsByClass(html, tagName, className)[0] ?? null;
}

export function normalizeYinnetProductName(name) {
  return String(name ?? "")
    .normalize("NFC")
    .replace(/\s+/g, " ")
    .trim();
}

function parsePriceBlock(priceBlock) {
  const warnings = [];
  const captionEl = findFirstByClass(priceBlock, "span", "yn-price-caption");
  const priceEl = findFirstByClass(priceBlock, "span", "price");
  const cycleEl = findFirstByClass(priceBlock, "span", "yn-price-cycle");

  const caption = captionEl ? stripTags(captionEl.inner) : "";
  const priceText = priceEl ? stripTags(priceEl.inner) : "";
  const cycleText = cycleEl ? stripTags(cycleEl.inner).replace(/\s+/g, "") : "";
  const from = /起/.test(caption);

  if (!priceText) {
    warnings.push("缺少价格文本");
    return { price: null, warnings };
  }

  const priceMatch = priceText.match(
    /^\s*(?:US\$|\$)?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*([A-Za-z]{3})?\s*$/,
  );
  if (!priceMatch) {
    warnings.push(`无法解析价格: ${priceText}`);
    return { price: null, warnings };
  }

  const amount = Number(priceMatch[1].replace(/,/g, ""));
  if (!Number.isFinite(amount) || amount <= 0) {
    warnings.push(`价格金额无效: ${priceText}`);
    return { price: null, warnings };
  }

  const currency = (priceMatch[2] ?? "").toUpperCase();
  if (currency !== "USD") {
    warnings.push(`不支持的币种: ${priceMatch[2] ?? "(缺失)"}`);
    return { price: null, warnings };
  }

  if (cycleText !== "月繳" && cycleText !== "月付") {
    warnings.push(`不支持的计费周期: ${cycleText || "(缺失)"}`);
    return { price: null, warnings };
  }

  const amountText = amount.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const label = `${from ? "起 " : ""}$${amountText} USD / 月付`;

  return {
    price: {
      amount,
      currency: "USD",
      billingCycle: cycleText,
      from,
      cycle: { value: "monthly", label },
    },
    warnings,
  };
}

/** 解析单个分类页 HTML。 */
export function parseYinnetCategoryHtml(html, { source = "" } = {}) {
  const text = String(html ?? "");
  const cards = findElementsByClass(text, "article", "yn-product-card");
  const products = [];
  const warnings = [];
  let priceStructureCount = 0;

  for (const cardEl of cards) {
    const card = cardEl.outer;
    const h2Match = card.match(/<h2\b[^>]*>([\s\S]*?)<\/h2>/i);
    const name = h2Match ? stripTags(h2Match[1]) : "";
    const normalizedName = normalizeYinnetProductName(name);
    if (!normalizedName) {
      warnings.push("商品卡片缺少产品名");
      continue;
    }

    const stockEl = findFirstByClass(card, "span", "yn-product-stock");
    let stock = null;
    if (stockEl) {
      const stockText = stripTags(stockEl.inner);
      const stockMatch = stockText.match(/([\d,]+)/);
      if (stockMatch) {
        const n = Number(stockMatch[1].replace(/,/g, ""));
        if (Number.isFinite(n) && Number.isInteger(n) && n >= 0) stock = n;
        else warnings.push(`${name}: 库存数值无效: ${stockText}`);
      } else {
        warnings.push(`${name}: 无法解析库存: ${stockText}`);
      }
    }

    const priceBlock =
      findFirstByClass(card, "div", "yn-product-price") ??
      findFirstByClass(card, "span", "yn-product-price");
    let price = null;
    if (priceBlock) {
      priceStructureCount++;
      const parsed = parsePriceBlock(priceBlock.outer);
      price = parsed.price;
      for (const w of parsed.warnings) warnings.push(`${name}: ${w}`);
    } else {
      warnings.push(`${name}: 未找到价格块`);
    }

    products.push({
      name,
      normalizedName,
      stock,
      price,
      source,
    });
  }

  return { products, warnings, priceStructureCount };
}

function extractStoreSlugs(html) {
  const slugs = new Set();
  const re = /\/store\/([A-Za-z0-9_-]+)/g;
  let m;
  while ((m = re.exec(String(html ?? "")))) slugs.add(m[1]);
  return [...slugs];
}

async function fetchTextWithRetry(url, options) {
  const {
    fetchImpl,
    timeoutMs,
    retries,
    sleep,
    headers = {},
  } = options;
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchImpl(url, {
        method: "GET",
        headers: {
          accept: "text/html,application/xhtml+xml",
          "user-agent": "vps-supermarket-yinnet-sync/1.0",
          ...headers,
        },
        redirect: "follow",
        signal: controller.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const html = await res.text();
      if (!html || !html.trim()) throw new Error("空页面");
      return html;
    } catch (e) {
      lastErr = e;
      if (attempt < retries) await sleep(400 * (attempt + 1));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error("请求失败");
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (true) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await fn(items[i], i);
    }
  }
  const workers = Array.from(
    { length: Math.min(Math.max(1, limit), items.length) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

/** 读取并解析 YINNET 官网全部必需分类页。 */
export async function fetchYinnetOfficial(options = {}) {
  const baseUrl = options.baseUrl ?? YINNET_OFFICIAL_BASE;
  const categories = options.categories ?? YINNET_CATEGORIES;
  const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retries = options.retries ?? DEFAULT_RETRIES;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const sleep =
    options.sleep ??
    ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const knownSlugs = new Set(YINNET_CATEGORIES);
  const extraCategorySlugs = new Set();
  const warnings = [];

  const results = await mapLimit(categories, concurrency, async (slug) => {
    const url = `${baseUrl}/index.php?rp=/store/${slug}`;
    try {
      const html = await fetchTextWithRetry(url, {
        fetchImpl,
        timeoutMs,
        retries,
        sleep,
        headers: options.headers,
      });
      for (const s of extractStoreSlugs(html)) {
        if (!knownSlugs.has(s)) extraCategorySlugs.add(s);
      }
      const parsed = parseYinnetCategoryHtml(html, { source: slug });
      if (parsed.products.length === 0) {
        throw new Error("解析到 0 个商品");
      }
      if (parsed.priceStructureCount === 0) {
        throw new Error("未找到价格结构");
      }
      for (const w of parsed.warnings) warnings.push(`${slug}: ${w}`);
      return {
        slug,
        url,
        ok: true,
        productCount: parsed.products.length,
        products: parsed.products,
        warnings: parsed.warnings,
      };
    } catch (e) {
      return {
        slug,
        url,
        ok: false,
        productCount: 0,
        products: [],
        warnings: [],
        error: e instanceof Error ? e.message : String(e),
      };
    }
  });

  const errors = [];
  const products = [];
  for (const r of results) {
    if (!r.ok) errors.push(`${r.slug}: ${r.error}`);
    else products.push(...r.products);
  }
  if (extraCategorySlugs.size > 0) {
    warnings.push(
      `官网发现未配置分类: ${[...extraCategorySlugs].join(", ")}`,
    );
  }

  return {
    ok: errors.length === 0,
    baseUrl,
    categories: results.map(({ products: _products, ...rest }) => rest),
    products,
    errors,
    warnings,
    extraCategorySlugs: [...extraCategorySlugs],
  };
}

function cloneProduct(product) {
  return {
    ...product,
    chips: Array.isArray(product.chips) ? [...product.chips] : [],
    cycles: Array.isArray(product.cycles)
      ? product.cycles.map((c) => ({ ...c }))
      : [],
    locations: Array.isArray(product.locations) ? [...product.locations] : [],
  };
}

/**
 * 纯函数：清理 YINNET specSummary，并按官网结果校正库存/价格。
 * 官网失败时保留上一版 YINNET 的库存/状态/价格，仍继续处理其他厂商。
 */
export function applyYinnetPostprocess({
  payload,
  previousData = null,
  officialData = null,
  providerName = YINNET_PROVIDER_NAME,
}) {
  if (!payload || typeof payload !== "object") {
    throw new Error("payload 无效");
  }

  const next = {
    ...payload,
    stock: payload.stock ? { ...payload.stock } : {},
  };
  const report = {
    providerName,
    officialApplied: false,
    reason: "",
    warnings: [],
    unmatchedStation: [],
    extraOfficial: [],
    preservedFromPrevious: 0,
    newProductsKept: 0,
  };

  const currentEntry = next.stock[providerName];
  const previousEntry = previousData?.stock?.[providerName];
  const stationProducts = Array.isArray(currentEntry?.products)
    ? currentEntry.products
    : [];

  const failureReasons = [];
  if (!officialData) {
    failureReasons.push("未获取到官网数据");
  } else {
    if (Array.isArray(officialData.errors) && officialData.errors.length) {
      failureReasons.push(...officialData.errors);
    } else if (officialData.ok === false) {
      failureReasons.push("官网分类页读取失败");
    }
    if (Array.isArray(officialData.categories)) {
      for (const c of officialData.categories) {
        if (c && c.ok === false) {
          const reason = `${c.slug ?? "分类页"}: ${c.error ?? "读取失败"}`;
          if (!failureReasons.includes(reason)) failureReasons.push(reason);
        }
      }
    }
    const officialProducts = Array.isArray(officialData.products)
      ? officialData.products
      : [];
    if (officialProducts.length === 0) {
      failureReasons.push("官网解析到 0 个商品");
    }
  }

  let officialMap = null;
  if (failureReasons.length === 0) {
    officialMap = new Map();
    const duplicates = [];
    for (const op of officialData.products) {
      const normalized = normalizeYinnetProductName(
        op.normalizedName ?? op.name,
      );
      if (!normalized) continue;
      if (officialMap.has(normalized)) duplicates.push(normalized);
      else officialMap.set(normalized, op);
    }
    if (duplicates.length > 0) {
      failureReasons.push(
        `官网存在重名套餐: ${[...new Set(duplicates)].join("、")}`,
      );
    }

    const stationNames = new Set();
    const unmatched = [];
    for (const sp of stationProducts) {
      const normalized = normalizeYinnetProductName(sp.name);
      stationNames.add(normalized);
      if (!officialMap.has(normalized)) unmatched.push(sp.name);
    }
    if (unmatched.length > 0) {
      failureReasons.push(
        `站内 YINNET 套餐在官网未找到: ${unmatched.join("、")}`,
      );
    }
    report.unmatchedStation = unmatched;

    for (const [normalized, op] of officialMap) {
      if (!stationNames.has(normalized)) {
        report.extraOfficial.push(op.name);
      }
    }
  }

  if (failureReasons.length === 0 && officialMap) {
    report.officialApplied = true;
    if (currentEntry) {
      const updatedProducts = stationProducts.map((product) => {
        const normalized = normalizeYinnetProductName(product.name);
        const official = officialMap.get(normalized);
        const updated = cloneProduct(product);

        if (official.stock !== null && official.stock !== undefined) {
          const stock = Number(official.stock);
          if (Number.isFinite(stock)) {
            if (stock === 0) {
              updated.inStock = false;
              updated.statusText = "缺货";
            } else if (stock > 0) {
              updated.inStock = true;
              updated.statusText = "有货";
            }
          }
        }

        if (official.price?.cycle?.label) {
          updated.cycles = [{ ...official.price.cycle }];
        } else {
          updated.cycles = [];
          report.warnings.push(
            `${product.name}: 官网价格缺失或无效，未写入价格`,
          );
        }
        return updated;
      });
      next.stock[providerName] = {
        ...currentEntry,
        products: updatedProducts,
      };
    }

    if (report.extraOfficial.length > 0) {
      report.warnings.push(
        `官网新增但站内没有的套餐（仅记录，不新增）: ${report.extraOfficial.join("、")}`,
      );
    }
    if (Array.isArray(officialData.warnings)) {
      report.warnings.push(...officialData.warnings);
    }
  } else {
    report.reason = failureReasons.join("；");

    const prevProducts = Array.isArray(previousEntry?.products)
      ? previousEntry.products
      : [];
    const prevByKey = new Map();
    const prevByName = new Map();
    for (const pp of prevProducts) {
      if (pp.key) prevByKey.set(pp.key, pp);
      const normalized = normalizeYinnetProductName(pp.name);
      if (normalized && !prevByName.has(normalized)) {
        prevByName.set(normalized, pp);
      }
    }

    const usedPrev = new Set();
    if (currentEntry) {
      const mergedProducts = stationProducts.map((product) => {
        const normalized = normalizeYinnetProductName(product.name);
        const prev =
          (product.key && prevByKey.get(product.key)) ||
          prevByName.get(normalized);
        const merged = cloneProduct(product);
        if (prev) {
          usedPrev.add(prev);
          merged.inStock = prev.inStock;
          merged.statusText = prev.statusText;
          merged.cycles = Array.isArray(prev.cycles)
            ? prev.cycles.map((c) => ({ ...c }))
            : [];
          report.preservedFromPrevious++;
        } else {
          merged.cycles = Array.isArray(product.cycles)
            ? product.cycles.map((c) => ({ ...c }))
            : [];
          report.newProductsKept++;
        }
        return merged;
      });

      for (const pp of prevProducts) {
        if (usedPrev.has(pp)) continue;
        mergedProducts.push(cloneProduct(pp));
        report.preservedFromPrevious++;
      }

      next.stock[providerName] = {
        ...currentEntry,
        products: mergedProducts,
      };
    } else if (previousEntry) {
      const products = prevProducts.map(cloneProduct);
      next.stock[providerName] = { ...previousEntry, products };
      report.preservedFromPrevious += products.length;
    } else {
      report.warnings.push("上一版数据中没有 YINNET 数据可保留");
    }
  }

  const finalEntry = next.stock[providerName];
  if (finalEntry && Array.isArray(finalEntry.products)) {
    next.stock[providerName] = {
      ...finalEntry,
      products: finalEntry.products.map((product) => {
        const cleaned = cleanYinnetSpecSummary(
          product.specSummary,
          providerName,
        );
        return cleaned === product.specSummary
          ? product
          : { ...product, specSummary: cleaned };
      }),
    };
  }

  return { payload: next, report };
}
