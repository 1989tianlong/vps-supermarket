/** 采集数据的类型与加载器（真实数据来自 data/stock-data.json，由 scripts/scrape-stock.mjs 产出） */

export type StockCycle = { value: string; label: string };

export type StockProduct = {
  key: string;
  name: string;
  specFull: string;
  chips: string[];
  cycles: StockCycle[];
  specSummary: string;
  locations: string[];
  group: string;
  inStock: boolean;
  statusText: string;
  lastProbeText: string;
  lastProbeFull: string;
  heatCount: number;
  heatTitle: string;
};

export type StockProvider = {
  name: string;
  buyClicks: number;
  count: number;
  blacklisted: boolean;
};

export type StockTag = { label: string; count: number };

export type StockEntry = {
  tags: StockTag[];
  products: StockProduct[];
};

export type BlacklistItem = { name: string; reason: string };

export type StockData = {
  fetchedAt: string;
  source: string;
  ticker: string;
  providers: StockProvider[];
  blacklist: BlacklistItem[];
  stock: Record<string, StockEntry>;
};

import localData from "@/data/stock-data.json";
import { site } from "@/config/site";
import {
  cleanYinnetSpecSummary,
  YINNET_PROVIDER_NAME,
} from "@/lib/yinnet-normalize.mjs";

const REMOTE_URL = `${site.repoRawUrl}/main/data/stock-data.json`;

// 数据包 > 2MB 会触发 Next 数据缓存上限警告，改用模块级 30 分钟缓存
const g = globalThis as unknown as {
  __vpsmStock?: { t: number; data: StockData };
};

/** 剥离公告中的原站推广链接，避免为他人导流 */
function cleanTicker(t: string): string {
  return t
    .split(" ⏎ ")
    .map((s) => s.replace(/ *·? *购买[:：]\s*https?:\/\/\S+/g, "").trim())
    .filter((s) => s.length > 8)
    .join(" ⏎ ");
}

/** 读取兜底：仅清理 YINNET specSummary 前缀，不改库存或价格。 */
function sanitizeStockData(data: StockData): StockData {
  const entry = data.stock?.[YINNET_PROVIDER_NAME];
  if (!entry || !Array.isArray(entry.products)) return data;
  return {
    ...data,
    stock: {
      ...data.stock,
      [YINNET_PROVIDER_NAME]: {
        ...entry,
        products: entry.products.map((product) => {
          const cleaned = cleanYinnetSpecSummary(
            product.specSummary,
            YINNET_PROVIDER_NAME,
          );
          return cleaned === product.specSummary
            ? product
            : { ...product, specSummary: cleaned };
        }),
      },
    },
  };
}

/**
 * 服务端获取采集数据：优先取 GitHub 上的最新版（实例内缓存 30 分钟），
 * 失败时回退到构建时打包的本地副本。
 */
export async function getStockData(): Promise<StockData | null> {
  const cached = g.__vpsmStock;
  if (cached && Date.now() - cached.t < 1800_000) return cached.data;
  try {
    const r = await fetch(REMOTE_URL, { cache: "no-store" });
    if (r.ok) {
      const j = sanitizeStockData((await r.json()) as StockData);
      if (j?.providers?.length) {
        j.ticker = cleanTicker(j.ticker);
        g.__vpsmStock = { t: Date.now(), data: j };
        return j;
      }
    }
  } catch {
    /* 回退到本地 */
  }
  const local = sanitizeStockData(localData as StockData);
  local.ticker = cleanTicker(local.ticker);
  return local;
}

/** 从 ticker 文本解析公告分段 */
export function parseTicker(ticker: string): { segments: string[] } {
  const segments = ticker
    .split(" ⏎ ")
    .map((s) => s.trim())
    .filter((s) => s.length > 8);
  return { segments };
}

/** 为厂商名生成稳定且 URL 友好的 slug（同名自动去重） */
export function makeVendorSlugMap(names: string[]): Map<string, string> {
  const used = new Set<string>();
  const map = new Map<string, string>();
  names.forEach((name, i) => {
    let s = name.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!s) s = `v${i + 1}`;
    const base = s;
    let n = 2;
    while (used.has(s)) s = `${base}-${n++}`;
    used.add(s);
    map.set(name, s);
  });
  return map;
}
