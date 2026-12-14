import { applyDecorators, Header } from '@nestjs/common';

/** When a version of a route stopped being the one to use, and when it will be gone. */
export interface Retirement {
  /** The moment the version was deprecated, as an ISO instant. */
  since: string;
  /** The moment after which the version may stop answering. Not before `since`. */
  sunset: string;
}

/**
 * Marks a version of a route that a newer one has replaced. Its answers then carry two headers:
 *
 * - `Deprecation` (RFC 9745) is a structured-field date: `@` and the seconds since 1970.
 * - `Sunset` (RFC 8594) is an HTTP date, such as `Wed, 31 Mar 2027 23:59:59 GMT`.
 *
 * The two RFCs really do use different formats. The headers are on every answer of the route
 * itself, errors included. Somebody the guard turns away never reaches the route, and gets
 * none. See docs/api-versions.md.
 */
export function Deprecated({ since, sunset }: Retirement): MethodDecorator {
  const from = Date.parse(since);
  const until = Date.parse(sunset);
  if (Number.isNaN(from) || Number.isNaN(until) || until < from) {
    throw new RangeError('A version is retired at or after the moment it is deprecated');
  }
  return applyDecorators(
    Header('Deprecation', `@${Math.floor(from / 1000)}`),
    Header('Sunset', new Date(until).toUTCString()),
  );
}
