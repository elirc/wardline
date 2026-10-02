import { Injectable } from '@nestjs/common';
import { hash, verify } from '@node-rs/argon2';
import { newToken } from './secrets';

// Argon2id is the library's default. These are OWASP's minimum costs for it.
const COSTS = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };

@Injectable()
export class Passwords {
  // Made at start-up, so the first refusal costs what every other one does.
  private readonly decoy = hash(newToken(), COSTS);

  hash(password: string): Promise<string> {
    return hash(password, COSTS);
  }

  /**
   * Whether the password is the stored one. Without a stored hash it still does the work of
   * checking one, so an unknown address takes as long to refuse as a wrong password.
   */
  async matches(stored: string | null, password: string): Promise<boolean> {
    const right = await verify(stored ?? (await this.decoy), password).catch(() => false);
    return right && stored !== null;
  }
}
