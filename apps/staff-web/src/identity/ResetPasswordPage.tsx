import { useMutation, useQueryClient } from '@tanstack/react-query';
import { newPassword, type IdentityError } from '@wardline/contracts';
import { ApiError, Button, ErrorNotice, Form, Notice, PageHeader, TextField } from '@wardline/ui';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { setPassword } from './api';
import { endSession, type SignInState } from './session';

const RULE = 'Use 12 to 128 characters';

type Problems = { password?: string; repeat?: string };

export function ResetPasswordPage() {
  const { token = '' } = useParams();
  const client = useQueryClient();
  const navigate = useNavigate();
  const [password, setNew] = useState('');
  const [repeat, setRepeat] = useState('');
  const [problems, setProblems] = useState<Problems>();
  const change = useMutation({
    mutationFn: (chosen: string) => setPassword(token, chosen),
    onSuccess: () => {
      // The API has ended every session of this account, a session in this tab included.
      endSession(client, 'password-changed');
      const state: SignInState = { notice: 'password-changed' };
      void navigate('/sign-in', { replace: true, state });
    },
  });

  const submit = () => {
    const found: Problems = {
      ...(!newPassword.safeParse(password).success && { password: RULE }),
      ...(password !== repeat && { repeat: 'The two passwords are not the same' }),
    };
    const fine = Object.keys(found).length === 0;
    setProblems(fine ? undefined : found);
    if (fine) change.mutate(password);
  };
  const failure = problems ? undefined : (change.error ?? undefined);
  const refused = failure instanceof ApiError ? failure.field('password') : undefined;
  // Used, older than an hour or never issued. The API does not say which.
  const spent =
    failure instanceof ApiError &&
    failure.code === ('password-reset-not-found' satisfies IdentityError);

  if (spent) {
    return (
      <>
        <PageHeader title="This link no longer works" />
        <Notice tone="warning">
          A link works once, and for one hour. Your password has not been changed.
        </Notice>
        <p>
          <Link to="/forgot-password">Ask for a new link</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Choose a new password" />
      <p>You will be signed out everywhere else.</p>
      <Form className="wl-form" onSubmit={submit} error={problems ?? failure}>
        {failure && !refused && !change.isPending && <ErrorNotice error={failure} />}
        <TextField
          label="New password"
          hint="At least 12 characters."
          type="password"
          value={password}
          onChange={(event) => setNew(event.target.value)}
          error={problems?.password ?? refused}
          autoComplete="new-password"
        />
        <TextField
          label="New password again"
          type="password"
          value={repeat}
          onChange={(event) => setRepeat(event.target.value)}
          error={problems?.repeat}
          autoComplete="new-password"
        />
        <div className="wl-actions">
          <Button type="submit" busy={change.isPending}>
            Change password
          </Button>
        </div>
      </Form>
    </>
  );
}
