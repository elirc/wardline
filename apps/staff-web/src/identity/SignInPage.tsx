import type { IdentityError } from '@wardline/contracts';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  Button,
  ErrorNotice,
  Form,
  Loading,
  Notice,
  PageHeader,
  TextField,
} from '@wardline/ui';
import { useRef, useState } from 'react';
import { Link, Navigate, useLocation } from 'react-router';
import { confirmCode, signIn, type Credentials } from './api';
import { expectCode, refreshSession, useSessionState, type SignInState } from './session';

const ARRIVALS: Record<NonNullable<SignInState['notice']>, string> = {
  expired: 'Your session ended. Sign in again to carry on where you were.',
  'signed-out': 'You have signed out.',
  'password-changed': 'Your password is changed. Sign in with the new one.',
};

// The API does not say which of the three was wrong, or whether the account is locked, so
// that nobody can find out which accounts exist. One message has to serve all of them.
const REFUSALS: Partial<Record<IdentityError, string>> = {
  'invalid-credentials':
    'The clinic group, email address or password is not right, or the account is locked. ' +
    'Five wrong passwords lock an account for 15 minutes.',
  'too-many-requests': 'Too many attempts from this network. Wait a minute and try again.',
};

const codeOf = (error: unknown) =>
  error instanceof ApiError ? (error.code as IdentityError | 'not-signed-in') : undefined;
const fieldOf = (error: unknown, path: string) =>
  error instanceof ApiError ? error.field(path) : undefined;

export function SignInPage() {
  const session = useSessionState();
  const state = useLocation().state as SignInState | null;
  // Until the person moves, the step is the one the API is waiting for: a page loaded again
  // in the middle of signing in carries on with the code.
  const [moved, setStep] = useState<'password' | 'code'>();
  // Set when the code step sent the person back to the start.
  const [restarted, setRestarted] = useState<'asked' | 'refused'>();

  if (session.isPending) return <Loading label="Checking who is signed in" />;
  const me = session.data?.me;
  if (me) {
    const mine = !state?.accountId || state.accountId === me.accountId;
    return <Navigate to={mine ? inside(state?.from) : '/'} replace />;
  }

  const step = moved ?? (session.data?.codeNeeded ? 'code' : 'password');
  if (step === 'code') {
    return (
      <CodeStep
        onStartAgain={(why) => {
          setRestarted(why);
          setStep('password');
        }}
      />
    );
  }
  return (
    <>
      <PageHeader title="Sign in" />
      {restarted === 'refused' ? (
        <Notice tone="warning">
          The code ran out, or was wrong too many times. Sign in again to get a new one.
        </Notice>
      ) : (
        state?.notice && !restarted && <Notice>{ARRIVALS[state.notice]}</Notice>
      )}
      <PasswordStep focusFirst={restarted !== undefined} onCodeNeeded={() => setStep('code')} />
      <p>
        <Link to="/forgot-password">Forgot your password?</Link>
      </p>
    </>
  );
}

/**
 * A path in this app, or the first page. An address such as `//example.com` has a path that a
 * browser would read as another site.
 */
function inside(from: string | undefined): string {
  return from && /^\/(?![/\\])/.test(from) ? from : '/';
}

type Missing = Partial<Record<keyof Credentials, string>>;

function missingFrom({ group, email, password }: Credentials): Missing | undefined {
  const missing: Missing = {
    ...(!group && { group: 'Enter your clinic group' }),
    ...(!email && { email: 'Enter your email address' }),
    ...(!password && { password: 'Enter your password' }),
  };
  return Object.keys(missing).length > 0 ? missing : undefined;
}

function PasswordStep({
  focusFirst,
  onCodeNeeded,
}: {
  focusFirst: boolean;
  onCodeNeeded: () => void;
}) {
  const client = useQueryClient();
  const [values, setValues] = useState<Credentials>({ group: '', email: '', password: '' });
  const [missing, setMissing] = useState<Missing>();
  const password = useRef<HTMLInputElement>(null);
  const attempt = useMutation({
    mutationFn: async (credentials: Credentials) => {
      const answer = await signIn(credentials);
      // The page moves on by itself once the session is known.
      if (answer.status === 'signed-in') await refreshSession(client);
      return answer;
    },
    onSuccess: (answer) => {
      if (answer.status === 'mfa-required') {
        expectCode(client);
        onCodeNeeded();
      }
    },
    onError: () => {
      // The password has to be typed again, so that is where the person continues.
      setValues((current) => ({ ...current, password: '' }));
      password.current?.focus();
    },
  });

  const submit = () => {
    const credentials = { ...values, group: values.group.trim(), email: values.email.trim() };
    const problems = missingFrom(credentials);
    setMissing(problems);
    if (!problems) attempt.mutate(credentials);
  };
  const set = (name: keyof Credentials) => (event: { target: { value: string } }) =>
    setValues((current) => ({ ...current, [name]: event.target.value }));
  const failure = missing ? undefined : (attempt.error ?? undefined);
  const code = codeOf(failure);
  const refusal = code && code !== 'not-signed-in' ? REFUSALS[code] : undefined;
  const errorFor = (name: keyof Credentials) => missing?.[name] ?? fieldOf(failure, name);

  return (
    <Form className="wl-form" onSubmit={submit} error={missing ?? failure}>
      {/* Not shown while trying again, so that the same answer is read out a second time. */}
      {failure &&
        !attempt.isPending &&
        (refusal ? <Notice tone="error">{refusal}</Notice> : <ErrorNotice error={failure} />)}
      <TextField
        label="Clinic group"
        hint="The short name your clinic signs in with."
        value={values.group}
        onChange={set('group')}
        error={errorFor('group')}
        autoFocus={focusFirst}
        autoComplete="organization"
        autoCapitalize="none"
        spellCheck={false}
      />
      <TextField
        label="Email address"
        type="email"
        value={values.email}
        onChange={set('email')}
        error={errorFor('email')}
        autoComplete="username"
      />
      <TextField
        label="Password"
        type="password"
        ref={password}
        value={values.password}
        onChange={set('password')}
        error={errorFor('password')}
        autoComplete="current-password"
      />
      <div className="wl-actions">
        <Button type="submit" busy={attempt.isPending}>
          Sign in
        </Button>
      </div>
    </Form>
  );
}

function CodeStep({ onStartAgain }: { onStartAgain: (why: 'asked' | 'refused') => void }) {
  const client = useQueryClient();
  const [code, setCode] = useState('');
  const [malformed, setMalformed] = useState<{ message: string }>();
  const confirm = useMutation({
    mutationFn: async (digits: string) => {
      await confirmCode(digits);
      await refreshSession(client);
    },
    onError: (error) => {
      // The half-finished sign-in is over: too slow, or too many wrong codes.
      const reason = codeOf(error);
      if (reason === 'mfa-code-spent' || reason === 'not-signed-in') onStartAgain('refused');
    },
  });

  const submit = () => {
    const digits = code.replace(/\s/g, '');
    const problem = /^\d{6}$/.test(digits) ? undefined : { message: 'Enter the 6 digits' };
    setMalformed(problem);
    if (!problem) confirm.mutate(digits);
  };
  const failure = malformed ? undefined : (confirm.error ?? undefined);
  const wrong = codeOf(failure) === 'mfa-code-wrong';
  const fieldError =
    malformed?.message ??
    (wrong ? 'That code is not right. Check it and try again.' : fieldOf(failure, 'code'));

  return (
    <>
      <PageHeader title="Enter your code" />
      <p>We have emailed you a 6-digit code. It works for 10 minutes.</p>
      <Form className="wl-form" onSubmit={submit} error={malformed ?? failure}>
        {failure && !fieldError && !confirm.isPending && <ErrorNotice error={failure} />}
        <TextField
          label="Code"
          value={code}
          onChange={(event) => setCode(event.target.value)}
          error={fieldError}
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
        />
        <div className="wl-actions">
          <Button type="submit" busy={confirm.isPending}>
            Continue
          </Button>
          <Button variant="secondary" onClick={() => onStartAgain('asked')}>
            Start again
          </Button>
        </div>
      </Form>
    </>
  );
}
