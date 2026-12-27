import { describe, it, expect } from 'vitest';
import { ipNetwork, sanitizeIpAddress } from './request-utils';

describe('sanitizeIpAddress', () => {
  it('should return valid IPv4 address', () => {
    expect(sanitizeIpAddress('192.168.1.1')).toBe('192.168.1.1');
  });

  it('should return valid IPv6 address', () => {
    expect(sanitizeIpAddress('::1')).toBe('::1');
    expect(sanitizeIpAddress('2001:db8::1')).toBe('2001:db8::1');
  });

  it('should return null for invalid IP', () => {
    expect(sanitizeIpAddress('not-an-ip')).toBeNull();
    expect(sanitizeIpAddress('999.999.999.999')).toBeNull();
  });

  it('should return null for undefined', () => {
    expect(sanitizeIpAddress(undefined)).toBeNull();
  });

  it('should return null for null', () => {
    expect(sanitizeIpAddress(null)).toBeNull();
  });

  it('should return null for empty string', () => {
    expect(sanitizeIpAddress('')).toBeNull();
  });
});

describe('ipNetwork', () => {
  it.each([
    ['an IPv4 address unchanged', '203.0.113.7', '203.0.113.7'],
    ['a full IPv6 address', '2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['zeros compressed after the prefix', '2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['zeros compressed inside the prefix', '2001:db8::2:3:4:5:6', '2001:db8:0:2::/64'],
    ['zeros compressed across the prefix boundary', '2001:db8::1', '2001:db8:0:0::/64'],
    ['a trailing ::', '2001:db8:1:2::', '2001:db8:1:2::/64'],
    ['a leading ::', '::1', '0:0:0:0::/64'],
    ['uppercase and leading zeros', '2001:0DB8:0001:0002::A', '2001:db8:1:2::/64'],
    ['a zone ID', 'fe80::1%en0', 'fe80:0:0:0::/64'],
    ['IPv4-mapped IPv6 as its IPv4 address', '::ffff:1.2.3.4', '1.2.3.4'],
    ['IPv4-mapped IPv6 in hex', '::FFFF:0102:0304', '1.2.3.4'],
    ['IPv4-mapped IPv6 written out in full', '0:0:0:0:0:ffff:192.168.0.255', '192.168.0.255'],
  ])('reads %s', (_label, ip, expected) => {
    expect(ipNetwork(ip)).toBe(expected);
  });
});
