import { contentTypeOf, displayNameOf } from './attachment-type';

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (value: string) => new TextEncoder().encode(value);

describe('contentTypeOf', () => {
  it('knows a PDF, a PNG and a JPEG by how they begin', () => {
    expect(contentTypeOf(text('%PDF-1.7\n'))).toBe('application/pdf');
    expect(contentTypeOf(bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe(
      'image/png',
    );
    expect(contentTypeOf(bytes(0xff, 0xd8, 0xff, 0xe0))).toBe('image/jpeg');
  });

  it('keeps nothing else, whatever it looks like at a glance', () => {
    expect(contentTypeOf(text('<html><script>alert(1)</script>'))).toBeNull();
    expect(contentTypeOf(text('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(contentTypeOf(text('GIF89a'))).toBeNull();
    expect(contentTypeOf(text(' %PDF-1.7'))).toBeNull();
    expect(contentTypeOf(text('%PDF'))).toBeNull();
    expect(contentTypeOf(bytes(0x89, 0x50, 0x4e, 0x47))).toBeNull();
    expect(contentTypeOf(bytes())).toBeNull();
  });
});

describe('displayNameOf', () => {
  it('keeps the last part of a path and drops control characters', () => {
    expect(displayNameOf('referral.pdf')).toBe('referral.pdf');
    expect(displayNameOf('../../etc/passwd')).toBe('passwd');
    expect(displayNameOf('C:\\scans\\x-ray.png')).toBe('x-ray.png');
    expect(displayNameOf('scan\r\nSet-Cookie: a=b.pdf')).toBe('scanSet-Cookie: a=b.pdf');
  });

  it('is never empty and never long', () => {
    expect(displayNameOf('')).toBe('file');
    expect(displayNameOf('folder/')).toBe('file');
    expect(displayNameOf('a'.repeat(500))).toHaveLength(200);
  });
});
