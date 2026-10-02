import { callerOf } from '../../src/platform/rate-limit';

describe('the key a caller is counted under', () => {
  it('is the address itself for IPv4, also when Node reports it in IPv6 form', () => {
    expect(callerOf('203.0.113.9')).toBe('203.0.113.9');
    expect(callerOf('::ffff:203.0.113.9')).toBe('203.0.113.9');
  });

  it('is the /64 for IPv6, because one subscriber holds all of it', () => {
    const network = '2001:db8:12:34::/64';
    expect(callerOf('2001:db8:12:34::1')).toBe(network);
    expect(callerOf('2001:0db8:0012:0034:aaaa:bbbb:cccc:dddd')).toBe(network);
    expect(callerOf('2001:db8:12:35::1')).not.toBe(network);
    expect(callerOf('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(callerOf('::1')).toBe('0:0:0:0::/64');
  });

  it('still counts a caller whose address is not known', () => {
    expect(callerOf(undefined)).toBe('unknown');
  });
});
