import {
  useId,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
} from 'react';
import { ApiError } from './api';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'secondary' | 'danger';
  /** Shows that work is under way and stops a second click. */
  busy?: boolean;
}

export function Button({ variant = 'primary', busy = false, disabled, ...props }: ButtonProps) {
  return (
    <button
      type="button"
      {...props}
      className={`wl-button wl-button-${variant}`}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
    />
  );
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

export function TextField(props: FieldProps & InputHTMLAttributes<HTMLInputElement>) {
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

export function SelectField(props: FieldProps & SelectHTMLAttributes<HTMLSelectElement>) {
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
  'not-signed-in': 'You have been signed out. Sign in again to continue.',
  forbidden: 'You do not have access to this. Ask your clinic admin if you need it.',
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

export function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <header className="wl-page-header">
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
