import { onlineManager, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { api, ApiError } from './api';
import { Button, ErrorNotice, Form, MainArea, TextField } from './components';
import { PersonCache } from './person-cache';
import { createQueryClient, shouldRetry } from './query-client';

const answerText = (status: number, text: string) =>
  jest.fn().mockResolvedValue({ ok: status < 400, status, text: async () => text });
const answer = (status: number, body: unknown) => answerText(status, JSON.stringify(body));

describe('api', () => {
  it('sends JSON to the versioned path', async () => {
    const fetch = (globalThis.fetch = answer(200, { id: '1' }));
    await expect(api('/things', { method: 'POST', body: { a: 1 } })).resolves.toEqual({ id: '1' });
    const [url, init] = fetch.mock.calls[0];
    expect(url).toBe('/api/v1/things');
    expect(init).toMatchObject({
      method: 'POST',
      body: '{"a":1}',
      headers: { accept: 'application/json', 'content-type': 'application/json' },
    });
  });

  it('sends an idempotency key when there is one, and no content type without a body', async () => {
    const fetch = (globalThis.fetch = answer(200, {}));
    await api('/things', { method: 'POST', idempotencyKey: 'k1' });
    expect(fetch.mock.calls[0][1].headers).toEqual({
      accept: 'application/json',
      'idempotency-key': 'k1',
    });
  });

  it('gives nothing back for an empty answer', async () => {
    globalThis.fetch = answerText(204, '');
    await expect(api('/things/1', { method: 'DELETE' })).resolves.toBeNull();
  });

  it.each([
    [200, '<html>Welcome to the hotel network</html>'],
    [200, '{"id":"1", "na'],
    [502, '<html>Bad gateway</html>'],
  ])('does not take an unreadable %i for an answer', async (status, text) => {
    globalThis.fetch = answerText(status, text);
    await expect(api('/things')).rejects.toMatchObject({ status, code: 'unreadable' });
  });

  it('does not call it offline when the connection drops halfway through the answer', async () => {
    const text = () => Promise.reject(new TypeError('terminated'));
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, text });
    await expect(api('/things')).rejects.toMatchObject({ status: 200, code: 'unreadable' });
  });

  it('passes on a request that the screen gave up', async () => {
    const stop = new AbortController();
    const reason = new DOMException('stopped', 'AbortError');
    const text = () => {
      stop.abort();
      return Promise.reject(reason);
    };
    globalThis.fetch = jest.fn().mockResolvedValue({ ok: true, status: 200, text });
    await expect(api('/things', { signal: stop.signal })).rejects.toBe(reason);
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

describe('a session that is gone', () => {
  const signedOut = new ApiError(401, 'not-signed-in');

  it('is reported whether a query or a save found out', async () => {
    const onSignedOut = jest.fn();
    const client = createQueryClient({ onSignedOut });
    const queryFn = jest.fn().mockRejectedValue(signedOut);
    await expect(client.fetchQuery({ queryKey: ['x'], queryFn })).rejects.toBe(signedOut);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
    const save = client.getMutationCache().build(client, { mutationFn: queryFn });
    await expect(save.execute(undefined)).rejects.toBe(signedOut);
    expect(onSignedOut).toHaveBeenCalledTimes(2);
    expect(onSignedOut).toHaveBeenLastCalledWith(client);
  });

  it('is not confused with a wrong password or a refusal', async () => {
    const onSignedOut = jest.fn();
    const client = createQueryClient({ onSignedOut });
    for (const error of [
      new ApiError(401, 'invalid-credentials'),
      new ApiError(403, 'forbidden'),
    ]) {
      const queryFn = jest.fn().mockRejectedValue(error);
      await expect(client.fetchQuery({ queryKey: [error.code], queryFn })).rejects.toBe(error);
    }
    expect(onSignedOut).not.toHaveBeenCalled();
  });
});

describe('a cache for each person', () => {
  const caches: QueryClient[] = [];
  const answers = new Map<string, (name: string) => void>();
  // The same key for everyone, as a screen would have.
  function Inbox({ owner }: { owner: string }) {
    const client = useQueryClient();
    if (!caches.includes(client)) caches.push(client);
    const inbox = useQuery({
      queryKey: ['inbox'],
      queryFn: () => new Promise<string>((resolve) => answers.set(owner, resolve)),
    });
    return <p>{inbox.data ?? 'Loading'}</p>;
  }
  const app = (personId: string, onSignedOut?: () => void) => (
    <PersonCache personId={personId} onSignedOut={onSignedOut}>
      <Inbox owner={personId} />
    </PersonCache>
  );

  beforeEach(() => {
    caches.length = 0;
    answers.clear();
  });

  it('starts empty for the next person, and empties the last person’s', async () => {
    const { rerender } = render(app('a-1'));
    answers.get('a-1')!('Letter for the first person');
    expect(await screen.findByText('Letter for the first person')).toBeVisible();

    rerender(app('a-2'));
    expect(screen.getByText('Loading')).toBeVisible();
    expect(caches).toHaveLength(2);
    await waitFor(() => expect(caches[0]!.getQueryCache().getAll()).toEqual([]));
    answers.get('a-2')!('Letter for the second person');
    expect(await screen.findByText('Letter for the second person')).toBeVisible();
  });

  it('keeps an answer that arrives late away from the next person', async () => {
    const { rerender } = render(app('a-1'));
    await waitFor(() => expect(answers.has('a-1')).toBe(true));
    rerender(app('a-2'));
    await waitFor(() => expect(answers.has('a-2')).toBe(true));
    answers.get('a-1')!('Letter for the first person');
    answers.get('a-2')!('Letter for the second person');
    expect(await screen.findByText('Letter for the second person')).toBeVisible();
    expect(screen.queryByText('Letter for the first person')).toBeNull();
    expect(
      JSON.stringify(
        caches[1]!
          .getQueryCache()
          .getAll()
          .map((query) => query.state),
      ),
    ).not.toContain('first');
  });

  it('keeps what is loaded while the person stays', async () => {
    const { rerender } = render(app('a-1'));
    answers.get('a-1')!('Letter for the first person');
    await screen.findByText('Letter for the first person');
    rerender(app('a-1'));
    expect(screen.getByText('Letter for the first person')).toBeVisible();
    expect(caches).toHaveLength(1);
  });

  it('does not report it for somebody who has already left', async () => {
    const onSignedOut = jest.fn();
    const { rerender } = render(app('a-1', onSignedOut));
    await waitFor(() => expect(caches).toHaveLength(1));
    rerender(app('a-2', onSignedOut));
    // A save of the first person is answered only now.
    const queryFn = () => Promise.reject(new ApiError(401, 'not-signed-in'));
    await caches[0]!.fetchQuery({ queryKey: ['x'], queryFn }).catch(() => undefined);
    expect(onSignedOut).not.toHaveBeenCalled();
  });

  it('reports a session that a request of the person found gone', async () => {
    const onSignedOut = jest.fn();
    render(app('a-1', onSignedOut));
    await waitFor(() => expect(caches).toHaveLength(1));
    const queryFn = () => Promise.reject(new ApiError(401, 'not-signed-in'));
    await caches[0]!.fetchQuery({ queryKey: ['x'], queryFn }).catch(() => undefined);
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });
});

describe('while the browser is offline', () => {
  beforeEach(() => onlineManager.setOnline(false));
  afterEach(() => onlineManager.setOnline(true));

  it('fails a save at once, and does not send it later', async () => {
    const client = createQueryClient();
    const send = jest.fn().mockRejectedValue(new ApiError(0, 'offline'));
    const save = client.getMutationCache().build(client, { mutationFn: send });
    await expect(save.execute(undefined)).rejects.toMatchObject({ code: 'offline' });
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('fails a query instead of loading for ever', async () => {
    const queryFn = jest.fn().mockRejectedValue(new ApiError(0, 'offline'));
    const query = createQueryClient().fetchQuery({ queryKey: ['x'], queryFn, retry: false });
    await expect(query).rejects.toMatchObject({ code: 'offline' });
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

  it('keeps focus on the button while it is busy, and does not submit twice', async () => {
    const onSubmit = jest.fn();
    const form = (busy: boolean) => (
      <Form onSubmit={onSubmit}>
        <TextField label="Name" />
        <Button type="submit" busy={busy}>
          Save
        </Button>
      </Form>
    );
    const { rerender } = render(form(false));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    rerender(form(true));
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toHaveFocus();
    // Browsers take the focus away from a disabled button, and jsdom does not.
    expect(save).toBeEnabled();
    expect(save).toHaveAttribute('aria-disabled', 'true');
    await userEvent.type(screen.getByLabelText('Name'), 'x{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('takes people to the first wrong field after a failed attempt', () => {
    const form = (error?: Error) => (
      <Form onSubmit={jest.fn()} error={error}>
        <TextField label="Name" />
        <TextField label="Email" error={error && 'Enter an email address'} />
        <TextField label="Phone" error={error && 'Enter a phone number'} />
      </Form>
    );
    const { rerender } = render(form());
    rerender(form(new Error('invalid')));
    expect(screen.getByLabelText('Email')).toHaveFocus();
  });

  it('moves focus to the page when the page changes, and not when it opens', () => {
    const { rerender } = render(<MainArea page="/">First</MainArea>);
    expect(screen.getByRole('main')).not.toHaveFocus();
    rerender(<MainArea page="/next">Second</MainArea>);
    expect(screen.getByRole('main')).toHaveFocus();
  });

  it('explains a refusal and offers a way to try again', async () => {
    const onRetry = jest.fn();
    const problem = {
      type: 'about:blank',
      status: 403,
      code: 'forbidden',
      title: 'You do not have access to this',
      detail: 'Only the author can change a draft',
    };
    render(<ErrorNotice error={new ApiError(403, 'forbidden', problem)} onRetry={onRetry} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Only the author can change a draft');
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });
});
