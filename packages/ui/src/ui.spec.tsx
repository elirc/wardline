import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, ApiError } from './api';
import { Button, ErrorNotice, TextField } from './components';
import { shouldRetry } from './query-client';

const answer = (status: number, body: unknown) =>
  jest.fn().mockResolvedValue({ ok: status < 400, status, json: async () => body });

describe('api', () => {
  it('sends JSON to the versioned path', async () => {
    const fetch = (globalThis.fetch = answer(200, { id: '1' }));
    await expect(api('/things', { method: 'POST', body: { a: 1 } })).resolves.toEqual({ id: '1' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/v1/things');
    expect(init).toMatchObject({ method: 'POST', body: '{"a":1}' });
  });

  it('turns a problem into an ApiError with its code and fields', async () => {
    globalThis.fetch = answer(400, {
      status: 400,
      code: 'invalid-request',
      title: 'The request is not valid',
      fields: [{ path: 'email', message: 'Enter an email address' }],
    });
    const error = await api('/things').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).code).toBe('invalid-request');
    expect((error as ApiError).field('email')).toBe('Enter an email address');
    expect((error as ApiError).field('name')).toBeUndefined();
  });

  it('says so when the server cannot be reached', async () => {
    globalThis.fetch = jest.fn().mockRejectedValue(new TypeError('failed'));
    await expect(api('/things')).rejects.toMatchObject({ code: 'offline' });
  });
});

describe('shouldRetry', () => {
  it('gives up at once when the answer was no', () => {
    expect(shouldRetry(0, new ApiError(403, 'forbidden'))).toBe(false);
    expect(shouldRetry(0, new ApiError(500, 'internal-error'))).toBe(true);
    expect(shouldRetry(2, new ApiError(0, 'offline'))).toBe(false);
  });
});

describe('components', () => {
  it('connects a field to its hint and its error', () => {
    render(<TextField label="Email" hint="Your work address" error="Enter an email address" />);
    const input = screen.getByLabelText('Email');
    expect(input).toHaveAccessibleDescription('Your work address Enter an email address');
    expect(input).toBeInvalid();
  });

  it('ignores clicks while busy', async () => {
    const onClick = jest.fn();
    render(
      <Button busy onClick={onClick}>
        Save
      </Button>,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('explains a refusal and offers a way to try again', async () => {
    const onRetry = jest.fn();
    render(<ErrorNotice error={new ApiError(403, 'forbidden')} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Ask your clinic admin');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
