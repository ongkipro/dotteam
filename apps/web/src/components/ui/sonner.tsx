import { Toaster as Sonner, type ToasterProps } from 'sonner'

// Ported without the upstream theme provider: DotTeam is light only (DEC-009),
// so the toaster is pinned to `light` and reads the A1a tokens from theme.css.
export function Toaster({ ...props }: ToasterProps) {
  return (
    <Sonner
      theme='light'
      // Bottom offsets read `--toaster-offset-bottom` (index.css raises it
      // above the mobile tab bar while that bar is shown), else Sonner's
      // 24 px desktop and 16 px mobile defaults.
      offset={{ bottom: 'var(--toaster-offset-bottom, 24px)' }}
      mobileOffset={{ bottom: 'var(--toaster-offset-bottom, 16px)' }}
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
