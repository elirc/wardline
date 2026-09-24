import '@testing-library/jest-dom';
import { TextDecoder, TextEncoder } from 'node:util';

// jsdom does not have these, and React Router needs them.
Object.assign(globalThis, { TextDecoder, TextEncoder });

// Rendering a screen for the first time can take several seconds on a busy laptop.
jest.setTimeout(30_000);
