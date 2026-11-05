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
  const pdf = (sent: string) => displayNameOf(sent, 'application/pdf');

  it('keeps the last part of a path and drops control characters', () => {
    expect(pdf('referral.pdf')).toBe('referral.pdf');
    expect(pdf('../../etc/passwd.pdf')).toBe('passwd.pdf');
    expect(pdf('C:\\scans\\x-ray.pdf')).toBe('x-ray.pdf');
    expect(pdf('scan\r\nSet-Cookie: a=b.pdf')).toBe('scanSet-Cookie: a=b.pdf');
    expect(pdf('scan\u0085\u009f.pdf')).toBe('scan.pdf');
  });

  it('gives the name the ending of the type that was found', () => {
    expect(pdf('scan.bat')).toBe('scan.bat.pdf');
    expect(pdf('result.html')).toBe('result.html.pdf');
    expect(pdf('notes')).toBe('notes.pdf');
    expect(pdf('REFERRAL.PDF')).toBe('REFERRAL.PDF');
    expect(pdf('.pdf')).toBe('.pdf.pdf');
    expect(displayNameOf('page.html', 'image/png')).toBe('page.html.png');
    expect(displayNameOf('x-ray.png', 'image/png')).toBe('x-ray.png');
    expect(displayNameOf('photo.jpg', 'image/jpeg')).toBe('photo.jpg');
    expect(displayNameOf('photo.JPEG', 'image/jpeg')).toBe('photo.JPEG');
    expect(displayNameOf('photo.png', 'image/jpeg')).toBe('photo.png.jpg');
  });

  it('does not let a direction mark show another ending than the real one', () => {
    // With the mark in place this is shown as "scanexe.pdf".
    expect(pdf('scan\u202efdp.exe')).toBe('scanfdp.exe.pdf');
    expect(pdf('scan\u200b\u2066.pdf\u2069')).toBe('scan.pdf');
  });

  it('is never empty and never long, and keeps its ending when it is cut', () => {
    expect(pdf('')).toBe('file.pdf');
    expect(pdf('folder/')).toBe('file.pdf');
    expect(pdf('\u202e')).toBe('file.pdf');
    const long = pdf('a'.repeat(500));
    expect(long).toHaveLength(200);
    expect(long.endsWith('.pdf')).toBe(true);
    expect(pdf(`${'a'.repeat(500)}.pdf`)).toBe(`${'a'.repeat(196)}.pdf`);
  });
});
