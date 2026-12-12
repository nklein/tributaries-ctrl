/** A host and port to listen on. */
export interface ListenAddress {
  host: string;
  port: number;
}

/**
 * Parse a listen address. Accepts "host:port", "[ipv6]:port", ":port"
 * (all interfaces), or a bare port number. Port 0 picks a free port.
 */
export function parseListenAddress(address: string | number): ListenAddress {
  if (typeof address === "number") {
    return { host: "", port: checkPort(address, String(address)) };
  }
  const match = /^(?:\[([^\]]+)\]|([^:]*)):(\d+)$/.exec(address.trim());
  if (!match) {
    throw new Error(`Invalid listen address "${address}": expected "host:port"`);
  }
  const host = match[1] ?? match[2] ?? "";
  return { host, port: checkPort(Number(match[3]), address) };
}

/** Format a host and port as "host:port", bracketing IPv6 hosts. */
export function formatAddress(host: string, port: number): string {
  return host.includes(":") ? `[${host}]:${port}` : `${host}:${port}`;
}

function checkPort(port: number, original: string): number {
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port in listen address "${original}"`);
  }
  return port;
}
