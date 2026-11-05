import type { AttachmentContentType } from '@wardline/contracts';

// How each allowed kind of file begins.
const SIGNATURES: readonly [AttachmentContentType, readonly number[]][] = [
  ['application/pdf', [0x25, 0x50, 0x44, 0x46, 0x2d]],
  ['image/png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ['image/jpeg', [0xff, 0xd8, 0xff]],
];

/**
 * What a file is, going by its first bytes. Its name and the type the upload claimed are not
 * looked at: both are whatever the sender typed. `null` for anything we do not keep.
 */
export function contentTypeOf(bytes: Uint8Array): AttachmentContentType | null {
  const match = SIGNATURES.find(([, start]) => start.every((byte, at) => bytes[at] === byte));
  return match ? match[0] : null;
}

// The endings a name may have for each kind of file. The first one is added when none fits.
const ENDINGS: Record<AttachmentContentType, readonly string[]> = {
  'application/pdf': ['.pdf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
};

const LONGEST = 200;

/**
 * A name that is safe to show, to put in a header and to save a download under: the last
 * part of whatever path was sent, without control and format characters, and with an ending
 * that fits the type we found. It is never used to find the file.
 *
 * The ending matters once the file is saved: from then on it decides what opens the file,
 * and the sender chose it. So `scan.bat` with the content of a PDF becomes `scan.bat.pdf`.
 * Format characters go because a direction mark can show an ending that is not the real one.
 */
export function displayNameOf(sent: string, contentType: AttachmentContentType): string {
  const last = sent.split(/[/\\]/).at(-1) ?? '';
  const name = last.replace(/[\p{Cc}\p{Cf}]/gu, '').trim() || 'file';
  const endings = ENDINGS[contentType];
  const lower = name.toLowerCase();
  const fits = endings.find((ending) => lower.endsWith(ending) && lower.length > ending.length);
  const ending = fits ? name.slice(-fits.length) : (endings[0] ?? '');
  const stem = fits ? name.slice(0, -fits.length) : name;
  // Cut by character and not by code unit, so that no half of a pair is left at the end.
  return (
    [...stem]
      .slice(0, LONGEST - ending.length)
      .join('')
      .trimEnd() + ending
  );
}
