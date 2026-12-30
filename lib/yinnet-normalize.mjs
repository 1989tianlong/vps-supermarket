export const YINNET_PROVIDER_NAME = "蔭雲 YINNET";

const YINNET_SPEC_PREFIX =
  /^class=(?:"yn-product-description"|&quot;yn-product-description&quot;)\s*/;

/**
 * 仅清理 YINNET 规格摘要开头的 class 属性残留，幂等。
 * 其他厂商或非字符串原样返回。
 */
export function cleanYinnetSpecSummary(
  specSummary,
  providerName = YINNET_PROVIDER_NAME,
) {
  if (providerName !== YINNET_PROVIDER_NAME) return specSummary;
  if (typeof specSummary !== "string") return specSummary;
  let out = specSummary;
  while (YINNET_SPEC_PREFIX.test(out)) {
    out = out.replace(YINNET_SPEC_PREFIX, "");
  }
  return out;
}
