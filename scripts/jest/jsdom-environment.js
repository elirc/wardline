const { TestEnvironment } = require('jest-environment-jsdom');

/**
 * jsdom has no `Request`, and React Router makes one for every navigation. Node's own accepts
 * only Node's abort signals, so those replace jsdom's.
 *
 * A test file can put the computer in a time zone of its choice, with `@time-zone Asia/Tokyo`
 * in the comment at its top. Setting `process.env.TZ` inside a test does nothing, because a
 * test sees a copy of the environment. The zone is put back when the file is done.
 */
module.exports = class extends TestEnvironment {
  constructor(config, context) {
    super(config, context);
    this.zone = context.docblockPragmas['time-zone'];
  }

  async setup() {
    await super.setup();
    Object.assign(this.global, { Request, Response, Headers, AbortController, AbortSignal });
    if (this.zone) {
      this.zoneBefore = process.env.TZ;
      process.env.TZ = this.zone;
    }
  }

  async teardown() {
    if (this.zone) {
      if (this.zoneBefore === undefined) delete process.env.TZ;
      else process.env.TZ = this.zoneBefore;
    }
    await super.teardown();
  }
};
