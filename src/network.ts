/**
 * Client address grouping for --group-ips: IPv4 addresses collapse to their
 * /24 network and IPv6 addresses to their /64, the usual allocation unit for
 * a single customer or VM. That makes scanners that rotate through a block of
 * addresses show up as one busy client.
 */

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

function ipv4Octets(ip: string): number[] | null {
  const m = IPV4.exec(ip);
  if (!m) return null;
  const octets = m.slice(1).map(Number);
  return octets.every((o) => o <= 255) ? octets : null;
}

/** Expands an IPv6 address into its eight 16-bit groups, or returns null. */
export function expandIpv6(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  const zone = addr.indexOf("%");
  if (zone !== -1) addr = addr.slice(0, zone);

  // An embedded IPv4 tail (::ffff:192.0.2.1) becomes the last two groups.
  const lastColon = addr.lastIndexOf(":");
  const tail = addr.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = ipv4Octets(tail);
    if (!octets) return null;
    addr =
      addr.slice(0, lastColon + 1) +
      ((octets[0]! << 8) | octets[1]!).toString(16) +
      ":" +
      ((octets[2]! << 8) | octets[3]!).toString(16);
  }

  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;

  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

/**
 * Returns the client's network: "203.0.113.0/24" or "2001:db8:85a3:8d3::/64".
 * IPv4-mapped IPv6 addresses are treated as IPv4. Anything that is not a
 * valid address (such as a hostname) is returned unchanged.
 */
export function networkOf(ip: string): string {
  const v4 = ipv4Octets(ip);
  if (v4) return `${v4[0]}.${v4[1]}.${v4[2]}.0/24`;

  const v6 = expandIpv6(ip);
  if (!v6) return ip;
  const mapped = v6.slice(0, 5).every((g) => g === 0) && v6[5] === 0xffff;
  if (mapped) {
    return `${v6[6]! >> 8}.${v6[6]! & 0xff}.${v6[7]! >> 8}.0/24`;
  }
  return `${v6.slice(0, 4).map((g) => g.toString(16)).join(":")}::/64`;
}
