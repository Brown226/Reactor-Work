// 服务端 token 展示统一口径：最小单位为 K，超过 M / 亿 / B 自动进位。
// 十进制进位（1K=1000），不用 1024。
const TOKEN_UNITS = [
  { threshold: 1_000_000_000, divisor: 1_000_000_000, suffix: "B" },
  { threshold: 100_000_000, divisor: 100_000_000, suffix: "亿" },
  { threshold: 1_000_000, divisor: 1_000_000, suffix: "M" },
  { threshold: 1_000, divisor: 1_000, suffix: "K" },
] as const;

function round(value: number): number {
  return Math.round(value * 10) / 10;
}

export function formatTokens(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const absolute = Math.abs(value);
  const unit = TOKEN_UNITS.find((item) => absolute >= item.threshold);
  if (!unit) return `${round(value / 1_000)}K`;
  return `${round(value / unit.divisor)}${unit.suffix}`;
}
