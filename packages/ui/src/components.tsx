import {
  useEffect,
  useId,
  useRef,
  type ComponentPropsWithRef,
  type MouseEvent,
  type ReactNode,
  type SubmitEvent,
} from 'react';
import { ApiError } from './api';

interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'primary' | 'secondary' | 'danger';
  /** Shows that work is under way and stops a second click. */
  busy?: boolean;
}

export function Button({ variant = 'primary', busy = false, onClick, ...props }: ButtonProps) {
  const click = (event: MouseEvent<HTMLButtonElement>) => {
    // Also stops a form from being submitted with the Enter key, which clicks this button.
    if (busy) event.preventDefault();
    else onClick?.(event);
  };
  // Not `disabled` while busy: the browser would move focus away from the button.
  return (
    <button
      type="button"
      {...props}
      onClick={click}
      className={`wl-button wl-button-${variant}`}
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
    />
  );
}

interface FormProps extends Omit<ComponentPropsWithRef<'form'>, 'onSubmit' | 'ref'> {
  onSubmit: () => void;
  /** What went wrong with the last attempt. Moves the reader to the first field to correct. */
  error?: unknown;
}

/** A form that takes people to the first wrong field. Its label, hint and error are then read out. */
export function Form({ onSubmit, error, ...props }: FormProps) {
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (error) form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [error]);
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    onSubmit();
  };
  return <form noValidate {...props} ref={form} onSubmit={submit} />;
}

interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
}

function FieldFrame({
  id,
  label,
  hint,
  error,
  children,
}: FieldProps & { id: string; children: ReactNode }) {
  return (
    <div className="wl-field">
      <label htmlFor={id}>{label}</label>
      {hint && <p id={`${id}-hint`}>{hint}</p>}
      {children}
      {error && (
        <p id={`${id}-error`} className="wl-field-error">
          {error}
        </p>
      )}
    </div>
  );
}

function describedBy(id: string, { hint, error }: FieldProps) {
  return [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
}

export function TextField(props: FieldProps & ComponentPropsWithRef<'input'>) {
  const id = useId();
  const { label, hint, error, ...input } = props;
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <input
        {...input}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, props)}
      />
    </FieldFrame>
  );
}

export function SelectField(props: FieldProps & ComponentPropsWithRef<'select'>) {
  const id = useId();
  const { label, hint, error, ...select } = props;
  return (
    <FieldFrame id={id} label={label} hint={hint} error={error}>
      <select
        {...select}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(id, props)}
      />
    </FieldFrame>
  );
}

export function Notice({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'success' | 'warning' | 'error';
  children: ReactNode;
}) {
  return (
    <div className={`wl-notice wl-notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      {children}
    </div>
  );
}

const EXPLANATIONS: Record<string, string> = {
  offline: 'We could not reach the server. Check your connection and try again.',
  unreadable: 'The answer did not arrive in one piece. Check what was saved before you try again.',
  'not-signed-in': 'You have been signed out. Sign in again to continue.',
};

/** Says what went wrong and, where there is a way forward, what to do. */
export function ErrorNotice({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const text =
    error instanceof ApiError
      ? (EXPLANATIONS[error.code] ?? error.message)
      : 'Something went wrong. Try again.';
  const reference = error instanceof ApiError ? error.problem?.requestId : undefined;
  return (
    <Notice tone="error">
      <p>{text}</p>
      {reference && <p className="wl-muted">Reference: {reference}</p>}
      {onRetry && (
        <Button variant="secondary" onClick={onRetry}>
          Try again
        </Button>
      )}
    </Notice>
  );
}

interface PageHeaderProps {
  title: string;
  /** For the browser's tab and history, when the title names a patient. */
  tabTitle?: string;
  actions?: ReactNode;
}

export function PageHeader({ title, tabTitle = title, actions }: PageHeaderProps) {
  return (
    <header className="wl-page-header">
      <title>{`${tabTitle} · Wardline`}</title>
      <h1>{title}</h1>
      {actions && <div className="wl-actions">{actions}</div>}
    </header>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="wl-empty">
      <h2>{title}</h2>
      {children}
    </div>
  );
}

export function Loading({ label = 'Loading' }: { label?: string }) {
  return (
    <p className="wl-muted" role="status">
      {label}…
    </p>
  );
}

/** For a router's error boundary, so that a crash in one screen leaves the rest usable. */
export function CrashNotice() {
  return (
    <>
      <PageHeader title="This page stopped working" />
      <p>Nothing you saved is lost. Load the page again, or choose another page.</p>
      <Button onClick={() => window.location.reload()}>Load again</Button>
    </>
  );
}

/** Moves focus to the main area on a change of page, as a full page load would have done. */
export function MainArea({ page, children }: { page: string; children: ReactNode }) {
  const main = useRef<HTMLElement>(null);
  const shown = useRef(page);
  useEffect(() => {
    if (shown.current === page) return;
    shown.current = page;
    main.current?.focus();
  }, [page]);
  return (
    <main id="main" className="wl-main" tabIndex={-1} ref={main}>
      {children}
    </main>
  );
}
