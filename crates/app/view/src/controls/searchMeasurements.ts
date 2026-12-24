const speed = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function searchMeasurements(
  depth: number | null,
  nodesPerSecond: number | null,
  threads: number | null,
) {
  const measurements = [];
  if (depth !== null) measurements.push(`depth ${depth}`);
  if (nodesPerSecond !== null) {
    measurements.push(
      nodesPerSecond < 1000
        ? `${nodesPerSecond} N/s`
        : `${speed.format(nodesPerSecond / 1000)} kN/s`,
    );
  }
  if (threads !== null)
    measurements.push(threads === 1 ? "1 thread" : `${threads} threads`);
  return measurements.join(" · ");
}
