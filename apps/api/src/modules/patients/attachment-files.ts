import { randomUUID } from 'node:crypto';
import type { ReadStream } from 'node:fs';
import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import { ENV, type Env } from '../../platform/env';

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const KEY = new RegExp(`^${UUID}/${UUID}$`);

/**
 * The file volume. A file lives under `{clinic group}/{uuid}`: the key is made here, and
 * nothing a person typed is ever part of a path.
 */
@Injectable()
export class AttachmentFiles {
  constructor(@Inject(ENV) private readonly env: Env) {}

  newKey(clinicGroupId: string): string {
    return `${clinicGroupId}/${randomUUID()}`;
  }

  /**
   * Writes a new file, and returns once the bytes are on the disk and not only handed to the
   * system: the row is written next, and after a power cut it must not point to an empty
   * file. If the write fails halfway, what was written is removed again.
   */
  async put(key: string, bytes: Uint8Array): Promise<void> {
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    try {
      // `wx` refuses to write over a file that is already there.
      await writeFile(path, bytes, { flag: 'wx', flush: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') await rm(path, { force: true });
      throw error;
    }
  }

  /** Fails if the file is not there, before anything is sent. */
  async read(key: string): Promise<ReadStream> {
    const file = await open(this.pathOf(key), 'r');
    return file.createReadStream();
  }

  async remove(key: string): Promise<void> {
    await rm(this.pathOf(key), { force: true });
  }

  private pathOf(key: string): string {
    // Keys come from `newKey` by way of the database. One of another shape is a fault.
    if (!KEY.test(key)) throw new Error('Not a storage key');
    return join(this.env.FILES_DIR, key);
  }
}
