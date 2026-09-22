import '@testing-library/jest-dom';
import { TextDecoder, TextEncoder } from 'node:util';

// jsdom does not have these, and React Router needs them.
Object.assign(globalThis, { TextDecoder, TextEncoder });
