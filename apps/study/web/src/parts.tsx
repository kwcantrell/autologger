// Small shared pieces of the Study screens: sections, muted text, load states and form fields.

import { Field, FieldDescription, FieldLabel, Spinner } from '@autologger/ui';
import { LoadErrorAlert } from '@autologger/ui/patterns';
import { type ReactNode, useEffect } from 'react';
import { errorMessage, isMissing } from './api.ts';

export const Muted = ({ children }: { children: ReactNode }) => (
  <p className="text-sm text-si-muted">{children}</p>
);

/** A one-line error under a form or row action. */
export const ErrorText = ({ error }: { error: unknown }) =>
  error ? (
    <p role="alert" className="text-sm text-destructive">
      {errorMessage(error)}
    </p>
  ) : null;

export function Section({
  title,
  children,
  action,
}: {
  title: ReactNode;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-si-muted">
      <Spinner aria-hidden="true" /> {label}
    </p>
  );
}

/** The block-level failure of a query: what failed, why, and Try again unless it can't help. */
export function LoadError({
  what,
  query,
}: {
  what: string;
  query: { error: unknown; refetch: () => unknown; isFetching: boolean };
}) {
  const missing = isMissing(query.error);
  return (
    <div role="alert">
      <LoadErrorAlert
        title={`Couldn't load ${what}`}
        missing={missing}
        onRetry={missing ? undefined : () => void query.refetch()}
        retrying={query.isFetching}
      >
        {errorMessage(query.error)}
      </LoadErrorAlert>
    </div>
  );
}

/** Loading, then an error, then `children(data)`. */
export function QueryState<T>({
  what,
  query,
  children,
}: {
  what: string;
  query: {
    data: T | undefined;
    error: unknown;
    isPending: boolean;
    isFetching: boolean;
    refetch: () => unknown;
  };
  children: (data: T) => ReactNode;
}) {
  if (query.data !== undefined) return <>{children(query.data)}</>;
  if (query.error) return <LoadError what={what} query={query} />;
  return <Loading />;
}

/** A labelled form control with an optional hint. */
export function LabeledField({
  id,
  label,
  hint,
  className,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Field className={className}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {children}
      {hint && <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription>}
    </Field>
  );
}

/** "3 practices", "1 practice": a count and its noun. */
export const plural = (n: number, one: string, many = `${one}s`) =>
  `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const TRUST_TONE: Record<string, string> = {
  primary: 'border-primary text-primary',
  reputable: 'border-(--si-line-strong) text-si-fg',
  community: 'border-si-line text-si-muted',
};

/** The browser tab and history entry name the screen: "<what> · Study". */
export function useDocumentTitle(what: string | undefined) {
  useEffect(() => {
    if (!what) return;
    document.title = `${what} · Study`;
  }, [what]);
}
