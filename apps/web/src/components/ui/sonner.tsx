import { Toaster as Sonner, type ToasterProps } from 'sonner'

// Ported without the upstream theme provider: DotTeam is light only (DEC-009),
// so the toaster is pinned to `light` and reads the A1a tokens from theme.css.
export function Toaster({ ...props }: ToasterProps) {
  return (
    <Sonner
      theme='light'
      className='toaster group [&_div[data-content]]:w-full'
      style={
        {
          '--normal-bg': 'var(--color-canvas)',
          '--normal-text': 'var(--color-text)',
          '--normal-border': 'var(--color-border)',
        } as React.CSSProperties
      }
      {...props}
    />
  )
}
