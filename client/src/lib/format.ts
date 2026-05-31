export function formatUsdc(raw: number | bigint): string {
  const value = Number(raw) / 1_000_000;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function formatBps(bps: number): string {
  return (bps / 100).toFixed(2) + "%";
}

export function truncateAddress(address: string, chars = 4): string {
  return `${address.slice(0, chars)}...${address.slice(-chars)}`;
}

export function formatTimestamp(unix: number): string {
  return new Date(unix * 1000).toLocaleString();
}
