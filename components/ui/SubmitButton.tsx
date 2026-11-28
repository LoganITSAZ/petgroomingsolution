"use client";

import type { ButtonHTMLAttributes } from "react";
import { useFormStatus } from "react-dom";

/**
 * A submit button that switches itself off while its form is posting.
 *
 * A double tap on a phone sent a server action twice — two bookings, two
 * reviews. The button reads the pending state of the form it sits in, so it
 * works inside any server-rendered `<form action={…}>` with no other wiring.
 */
export function SubmitButton({
  children,
  pendingLabel,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { pendingLabel?: string }) {
  const { pending } = useFormStatus();
  return (
    <button {...rest} type="submit" disabled={pending || disabled} aria-busy={pending || undefined}>
      {pending && pendingLabel ? pendingLabel : children}
    </button>
  );
}
