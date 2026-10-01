import { useMutation } from '@tanstack/react-query';
import { ApiError, Button, ErrorNotice, Form, Notice, PageHeader, TextField } from '@wardline/ui';
import { useState } from 'react';
import { Link } from 'react-router';
import { requestPasswordReset } from './api';

type Missing = { group?: string; email?: string };

export function ForgotPasswordPage() {
  const [group, setGroup] = useState('');
  const [email, setEmail] = useState('');
  const [missing, setMissing] = useState<Missing>();
  const request = useMutation({ mutationFn: requestPasswordReset });

  const submit = () => {
    const account = { group: group.trim(), email: email.trim() };
    const problems: Missing = {
      ...(!account.group && { group: 'Enter your clinic group' }),
      ...(!account.email && { email: 'Enter your email address' }),
    };
    const complete = Object.keys(problems).length === 0;
    setMissing(complete ? undefined : problems);
    if (complete) request.mutate(account);
  };
  const failure = missing ? undefined : (request.error ?? undefined);
  const fieldOf = (path: string) => (failure instanceof ApiError ? failure.field(path) : undefined);

  if (request.isSuccess) {
    return (
      <>
        <PageHeader title="Check your email" />
        {/* The same words whether or not the account exists, as the API answers the same. */}
        <Notice tone="success">
          If there is an account with that clinic group and address, we have sent it a link for
          setting a new password.
        </Notice>
        <p>
          <Link to="/sign-in">Back to sign in</Link>
        </p>
      </>
    );
  }
  return (
    <>
      <PageHeader title="Set a new password" />
      <p>We will email you a link for choosing a new password.</p>
      <Form className="wl-form" onSubmit={submit} error={missing ?? failure}>
        {failure && !request.isPending && <ErrorNotice error={failure} />}
        <TextField
          label="Clinic group"
          hint="The short name your clinic signs in with."
          value={group}
          onChange={(event) => setGroup(event.target.value)}
          error={missing?.group ?? fieldOf('group')}
          autoComplete="organization"
          autoCapitalize="none"
          spellCheck={false}
        />
        <TextField
          label="Email address"
          type="email"
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          error={missing?.email ?? fieldOf('email')}
          autoComplete="username"
        />
        <div className="wl-actions">
          <Button type="submit" busy={request.isPending}>
            Send the link
          </Button>
        </div>
      </Form>
      <p>
        <Link to="/sign-in">Back to sign in</Link>
      </p>
    </>
  );
}
