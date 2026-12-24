const speed = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function searchMeasurements(
  depth: number | null,
  nodesPerSecond: number | null,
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
  return measurements.join(" · ");
}
