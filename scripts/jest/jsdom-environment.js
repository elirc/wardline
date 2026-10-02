const { TestEnvironment } = require('jest-environment-jsdom');

/**
 * jsdom has no `Request`, and React Router makes one for every navigation. Node's own accepts
 * only Node's abort signals, so those replace jsdom's.
 */
module.exports = class extends TestEnvironment {
  async setup() {
    await super.setup();
    Object.assign(this.global, { Request, Response, Headers, AbortController, AbortSignal });
  }
};
