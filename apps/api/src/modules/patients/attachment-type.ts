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

/**
 * A name that is safe to show and to put in a header: the last part of whatever path was
 * sent, without control characters. It is never used to find the file.
 */
export function displayNameOf(sent: string): string {
  const last = sent.split(/[/\\]/).at(-1) ?? '';
  const printable = [...last].filter((character) => character >= ' ' && character !== '\u007f');
  return printable.join('').trim().slice(0, 200) || 'file';
}
