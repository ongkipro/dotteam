import * as React from 'react'
import { cn } from '@/lib/utils'

// Shared frame of every responsive command dialog (`ui.responsive-dialog`,
// REPAIR-UI-DIALOG-CONTROLS): full screen below 768 px, centered from `md`.
// The dialog never scrolls as a whole: only `ResponsiveDialogBody` scrolls,
// keeping the title, inline errors and `ResponsiveDialogPinned` footer inside
// the viewport at both 390×844 and 390×600 (on-screen keyboard).
//
// Callers keep rendering `<DialogContent showCloseButton={...} className={...}>`
// directly so `tests/unit/ui-primitives-dialog-close.test.ts` continues to audit
// which dialogs hide the corner close button.

/** Full screen below 768 px, the centered dialog from `md` (docs/spec/03 "Detail / composer"). */
export const RESPONSIVE_DIALOG_FRAME =
  'inset-0 flex h-dvh max-w-full translate-x-0 translate-y-0 flex-col overflow-hidden rounded-none border-0 sm:max-w-full md:inset-auto md:top-[50%] md:left-[50%] md:h-auto md:max-h-[calc(100dvh-4rem)] md:max-w-lg md:translate-x-[-50%] md:translate-y-[-50%] md:rounded-lg md:border'

/** Responsive dialog frame class, optionally widened to `md:max-w-2xl`. */
export function responsiveDialogClass({
  wide = false,
  className,
}: { wide?: boolean; className?: string } = {}): string {
  return cn(RESPONSIVE_DIALOG_FRAME, wide && 'md:max-w-2xl', className)
}

/** The form of a responsive dialog: shrinks to the dialog height below `md` so the body alone scrolls. */
export const DIALOG_FORM = 'flex min-h-0 min-w-0 flex-1 flex-col text-sm md:flex-initial'

/**
 * The bounded body of a responsive dialog, the only part that scrolls;
 * `-m-1 p-1` keep focus rings inside the scroll clip without moving controls.
 */
export const DIALOG_BODY = '-m-1 flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-1 md:flex-initial'

/** The rule between a scrolling body and the pinned errors and footer below it. */
export const PINNED_FOOTER_RULE = '-mx-6 border-t border-border px-6 pt-4'

/** The pinned-footer rule shown below 768 px only (short desktop forms need no divider). */
export const PINNED_FOOTER_MOBILE_RULE =
  'max-md:-mx-6 max-md:border-t max-md:border-border max-md:px-6 max-md:pt-4'

/** 44 px touch targets below 768 px; the contract's 36 px buttons from `md`. */
export const DIALOG_BUTTON = 'h-11 md:h-9'

/** 44 px fields below 768 px with the 16 px mobile font; 36 px and 14 px from `md`. */
export const DIALOG_FIELD = 'h-11 text-base md:h-9 md:text-sm'

function ResponsiveDialogBody({
  className,
  ...props
}: React.ComponentProps<'div'> & { 'data-slot'?: string }) {
  return (
    <div
      data-slot={props['data-slot'] ?? 'responsive-dialog-body'}
      className={cn(DIALOG_BODY, className)}
      {...props}
    />
  )
}

function ResponsiveDialogPinned({
  rule = 'none',
  className,
  ...props
}: React.ComponentProps<'div'> & {
  rule?: 'none' | 'always' | 'mobile'
  'data-slot'?: string
}) {
  return (
    <div
      data-slot={props['data-slot'] ?? 'responsive-dialog-pinned'}
      className={cn(
        'flex shrink-0 flex-col gap-4',
        rule === 'always' && PINNED_FOOTER_RULE,
        rule === 'mobile' && PINNED_FOOTER_MOBILE_RULE,
        className
      )}
      {...props}
    />
  )
}

export { ResponsiveDialogBody, ResponsiveDialogPinned }
