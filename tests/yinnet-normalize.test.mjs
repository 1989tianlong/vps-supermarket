import test from "node:test";
import assert from "node:assert/strict";
import {
  cleanYinnetSpecSummary,
  YINNET_PROVIDER_NAME,
} from "../lib/yinnet-normalize.mjs";

test("清理 raw 双引号前缀", () => {
  assert.equal(
    cleanYinnetSpecSummary('class="yn-product-description"CPU：1核 · 1GB'),
    "CPU：1核 · 1GB",
  );
});

test("清理 &quot; 转义前缀", () => {
  assert.equal(
    cleanYinnetSpecSummary(
      "class=&quot;yn-product-description&quot;CPU：2核",
      YINNET_PROVIDER_NAME,
    ),
    "CPU：2核",
  );
});

test("清理重复前缀且幂等", () => {
  const input =
    'class="yn-product-description"class="yn-product-description"CPU：4核';
  const once = cleanYinnetSpecSummary(input);
  assert.equal(once, "CPU：4核");
  assert.equal(cleanYinnetSpecSummary(once), once);
});

test("空字符串、无前缀、正文中间相同文字保持不变", () => {
  assert.equal(cleanYinnetSpecSummary(""), "");
  assert.equal(cleanYinnetSpecSummary("CPU：1核 · 1GB"), "CPU：1核 · 1GB");
  assert.equal(
    cleanYinnetSpecSummary('CPU：1核 class="yn-product-description" 备注'),
    'CPU：1核 class="yn-product-description" 备注',
  );
});

test("其他厂商即使有同样前缀也不修改", () => {
  const input = 'class="yn-product-description"CPU：1核';
  assert.equal(cleanYinnetSpecSummary(input, "其他厂商"), input);
  assert.equal(cleanYinnetSpecSummary(input, "蔭雲 YINNET "), input);
});
