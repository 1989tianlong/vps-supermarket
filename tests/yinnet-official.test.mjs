import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  applyYinnetPostprocess,
  fetchYinnetOfficial,
  parseYinnetCategoryHtml,
} from "../scripts/yinnet-official.mjs";
import { YINNET_PROVIDER_NAME } from "../lib/yinnet-normalize.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sgvpsHtml = fs.readFileSync(
  path.join(__dirname, "fixtures", "sgvps.html"),
  "utf8",
);

function cardHtml({
  name,
  stock,
  caption = "",
  price = "$10.00 USD",
  cycle = "月繳",
}) {
  const stockHtml =
    stock === null
      ? ""
      : `<span class="yn-product-stock"><span>${stock}</span> 可用</span>`;
  const priceHtml =
    price === null
      ? ""
      : `<div class="product-pricing yn-product-price">
          ${caption ? `<span class="yn-price-caption">${caption}</span>` : ""}
          <span class="price">${price}</span>
          <span class="yn-price-cycle">${cycle}</span>
        </div>`;
  return `<article class="product yn-product-card">
    <header><h2>${name}</h2>${stockHtml}</header>
    ${priceHtml}
    <footer><span>選擇方案</span></footer>
  </article>`;
}

function product({
  name,
  key = `${name}||`,
  specSummary = 'class="yn-product-description"CPU：1核',
  inStock = true,
  statusText = "有货",
  cycles = [],
}) {
  return {
    key,
    name,
    specFull: name,
    chips: [],
    cycles,
    specSummary,
    locations: [],
    group: "",
    inStock,
    statusText,
    lastProbeText: "",
    lastProbeFull: "",
    heatCount: 0,
    heatTitle: "",
  };
}

test("解析真实 sgvps 分类页的库存与价格", () => {
  const parsed = parseYinnetCategoryHtml(sgvpsHtml, { source: "sgvps" });
  assert.equal(parsed.products.length, 4);
  assert.deepEqual(
    parsed.products.map((p) => p.name),
    ["新加坡| VPS ①", "新加坡| VPS ②", "新加坡| VPS ③", "新加坡| VPS ④"],
  );
  assert.deepEqual(
    parsed.products.map((p) => p.stock),
    [0, 0, 5, 9],
  );
  assert.deepEqual(
    parsed.products.map((p) => p.price?.cycle),
    [
      { value: "monthly", label: "起 $10.00 USD / 月付" },
      { value: "monthly", label: "起 $16.00 USD / 月付" },
      { value: "monthly", label: "起 $30.00 USD / 月付" },
      { value: "monthly", label: "起 $45.00 USD / 月付" },
    ],
  );
  assert.ok(parsed.products.every((p) => p.price?.from === true));
});

test("解析 0、正整数、无库存标记、带起/不带起、千位逗号", () => {
  const html = [
    cardHtml({ name: "零库存", stock: 0, caption: "起" }),
    cardHtml({ name: "正整数", stock: 12 }),
    cardHtml({ name: "无库存标记", stock: null, caption: "起" }),
    cardHtml({
      name: "千位逗号",
      stock: 3,
      price: "$1,300.00 USD",
      caption: "",
    }),
  ].join("\n");
  const parsed = parseYinnetCategoryHtml(html, { source: "test" });
  assert.equal(parsed.products.length, 4);
  assert.equal(parsed.products[0].stock, 0);
  assert.equal(parsed.products[0].price.cycle.label, "起 $10.00 USD / 月付");
  assert.equal(parsed.products[1].stock, 12);
  assert.equal(parsed.products[1].price.cycle.label, "$10.00 USD / 月付");
  assert.equal(parsed.products[2].stock, null);
  assert.equal(parsed.products[2].price.cycle.label, "起 $10.00 USD / 月付");
  assert.equal(parsed.products[3].price.amount, 1300);
  assert.equal(
    parsed.products[3].price.cycle.label,
    "$1,300.00 USD / 月付",
  );
});

test("未知币种或周期不猜测，价格为空并记录告警", () => {
  const html = [
    cardHtml({ name: "欧元", stock: 1, price: "$10.00 EUR" }),
    cardHtml({ name: "年缴", stock: 1, price: "$10.00 USD", cycle: "年繳" }),
  ].join("\n");
  const parsed = parseYinnetCategoryHtml(html, { source: "test" });
  assert.equal(parsed.products[0].price, null);
  assert.equal(parsed.products[1].price, null);
  assert.ok(parsed.warnings.some((w) => w.includes("币种")));
  assert.ok(parsed.warnings.some((w) => w.includes("周期")));
});

test("官网校正成功：映射库存、补价格、清理前缀、key 不变、其他厂商不动", () => {
  const other = {
    tags: [],
    products: [product({ name: "其他产品", key: "other-key" })],
  };
  const yinnetProducts = [
    product({
      name: "新加坡| VPS ①",
      key: "新加坡| VPS ①||",
      inStock: true,
      statusText: "有货",
    }),
    product({
      name: "美國| VPS ②",
      key: "美國| VPS ②||",
      inStock: false,
      statusText: "缺货",
    }),
    product({
      name: "日本| VPS ③",
      key: "日本| VPS ③||",
      inStock: false,
      statusText: "缺货",
    }),
  ];
  const payload = {
    fetchedAt: "2026-12-28T15:45:50.320Z",
    providers: [],
    blacklist: [],
    stock: {
      [YINNET_PROVIDER_NAME]: { tags: [], products: yinnetProducts },
      其他厂商: other,
    },
  };
  const officialData = {
    ok: true,
    errors: [],
    warnings: [],
    products: [
      {
        name: "新加坡| VPS ①",
        stock: 0,
        price: { cycle: { value: "monthly", label: "起 $10.00 USD / 月付" } },
      },
      {
        name: "美國| VPS ②",
        stock: 5,
        price: { cycle: { value: "monthly", label: "$20.00 USD / 月付" } },
      },
      {
        name: "日本| VPS ③",
        stock: null,
        price: { cycle: { value: "monthly", label: "$30.00 USD / 月付" } },
      },
      {
        name: "官网新增| VPS ⑨",
        stock: 1,
        price: { cycle: { value: "monthly", label: "$9.00 USD / 月付" } },
      },
    ],
  };

  const beforeKeys = yinnetProducts.map((p) => p.key);
  const { payload: next, report } = applyYinnetPostprocess({
    payload,
    previousData: null,
    officialData,
  });

  assert.equal(report.officialApplied, true);
  const result = next.stock[YINNET_PROVIDER_NAME].products;
  assert.equal(result[0].inStock, false);
  assert.equal(result[0].statusText, "缺货");
  assert.equal(result[1].inStock, true);
  assert.equal(result[1].statusText, "有货");
  assert.equal(result[2].inStock, false);
  assert.equal(result[2].statusText, "缺货");
  assert.equal(result[2].cycles[0].label, "$30.00 USD / 月付");
  assert.ok(result.every((p) => !p.specSummary.includes("yn-product-description")));
  assert.deepEqual(result.map((p) => p.key), beforeKeys);
  assert.deepEqual(report.extraOfficial, ["官网新增| VPS ⑨"]);
  assert.deepEqual(next.stock["其他厂商"], other);
});

test("官网失败降级：保留上一版库存/价格，仍清理前缀，其余厂商继续更新", () => {
  const oldYinnet = {
    tags: [],
    products: [
      product({
        name: "新加坡| VPS ①",
        key: "新加坡| VPS ①||",
        inStock: false,
        statusText: "缺货",
        cycles: [{ value: "monthly", label: "起 $10.00 USD / 月付" }],
      }),
      product({
        name: "上一版独有",
        key: "上一版独有||",
        inStock: false,
        statusText: "缺货",
        cycles: [{ value: "monthly", label: "$5.00 USD / 月付" }],
      }),
    ],
  };
  const previousData = {
    stock: {
      [YINNET_PROVIDER_NAME]: oldYinnet,
      其他厂商: { tags: [], products: [] },
    },
  };
  const payload = {
    fetchedAt: "2026-12-30T00:00:00.000Z",
    providers: [],
    blacklist: [],
    stock: {
      [YINNET_PROVIDER_NAME]: {
        tags: [],
        products: [
          product({
            name: "新加坡| VPS ①",
            key: "新加坡| VPS ①||",
            inStock: true,
            statusText: "有货",
            cycles: [],
          }),
          product({
            name: "本次新增套餐",
            key: "本次新增套餐||",
            inStock: true,
            statusText: "有货",
            cycles: [],
          }),
        ],
      },
      其他厂商: {
        tags: [],
        products: [product({ name: "其他厂商新产品", key: "new-other" })],
      },
    },
  };
  const officialData = {
    ok: false,
    errors: ["sgvps: HTTP 500"],
    products: [],
    warnings: [],
  };

  const { payload: next, report } = applyYinnetPostprocess({
    payload,
    previousData,
    officialData,
  });

  assert.equal(report.officialApplied, false);
  assert.match(report.reason, /sgvps: HTTP 500/);
  const products = next.stock[YINNET_PROVIDER_NAME].products;
  const sg = products.find((p) => p.name === "新加坡| VPS ①");
  const added = products.find((p) => p.name === "本次新增套餐");
  const oldOnly = products.find((p) => p.name === "上一版独有");

  assert.equal(sg.inStock, false);
  assert.equal(sg.statusText, "缺货");
  assert.equal(sg.cycles[0].label, "起 $10.00 USD / 月付");
  assert.equal(added.inStock, true);
  assert.equal(added.statusText, "有货");
  assert.deepEqual(added.cycles, []);
  assert.equal(oldOnly.inStock, false);
  assert.equal(oldOnly.cycles[0].label, "$5.00 USD / 月付");
  assert.ok(
    products.every((p) => !p.specSummary.includes("yn-product-description")),
  );
  assert.equal(
    next.stock["其他厂商"].products[0].name,
    "其他厂商新产品",
  );
});

test("站内 YINNET 产品在官网对不上时按失败降级", () => {
  const payload = {
    stock: {
      [YINNET_PROVIDER_NAME]: {
        tags: [],
        products: [
          product({ name: "新加坡| VPS ①", inStock: true, statusText: "有货" }),
          product({ name: "官网缺失套餐", inStock: true, statusText: "有货" }),
        ],
      },
    },
  };
  const previousData = {
    stock: {
      [YINNET_PROVIDER_NAME]: {
        tags: [],
        products: [
          product({
            name: "新加坡| VPS ①",
            inStock: false,
            statusText: "缺货",
            cycles: [{ value: "monthly", label: "起 $10.00 USD / 月付" }],
          }),
          product({
            name: "官网缺失套餐",
            inStock: false,
            statusText: "缺货",
            cycles: [{ value: "monthly", label: "$30.00 USD / 月付" }],
          }),
        ],
      },
    },
  };
  const officialData = {
    ok: true,
    errors: [],
    warnings: [],
    products: [
      {
        name: "新加坡| VPS ①",
        stock: 0,
        price: { cycle: { value: "monthly", label: "起 $10.00 USD / 月付" } },
      },
    ],
  };
  const { report, payload: next } = applyYinnetPostprocess({
    payload,
    previousData,
    officialData,
  });
  assert.equal(report.officialApplied, false);
  assert.match(report.reason, /官网缺失套餐/);
  assert.ok(
    next.stock[YINNET_PROVIDER_NAME].products.every(
      (p) => p.inStock === false && p.statusText === "缺货",
    ),
  );
});

test("fetchYinnetOfficial 不访问网络：分类页失败/空页视为失败", async () => {
  let calls = 0;
  const failed = await fetchYinnetOfficial({
    categories: ["sgvps"],
    retries: 1,
    sleep: async () => {},
    fetchImpl: async () => {
      calls++;
      return {
        ok: false,
        status: 500,
        text: async () => "",
      };
    },
  });
  assert.equal(failed.ok, false);
  assert.equal(calls, 2);
  assert.ok(failed.errors.some((e) => e.includes("HTTP 500")));

  const empty = await fetchYinnetOfficial({
    categories: ["sgvps"],
    retries: 0,
    sleep: async () => {},
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => "   ",
    }),
  });
  assert.equal(empty.ok, false);
  assert.ok(empty.errors.some((e) => e.includes("空页面")));
});
