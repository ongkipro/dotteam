import * as React from 'react'
import * as CheckboxPrimitive from '@radix-ui/react-checkbox'
import { CheckIcon } from 'lucide-react'
import { cn } from '@/lib/utils'

function Checkbox({
  className,
  ...props
}: React.ComponentProps<typeof CheckboxPrimitive.Root>) {
  return (
    <CheckboxPrimitive.Root
      data-slot='checkbox'
      className={cn(
        'group/checkbox peer inline-flex size-4 shrink-0 items-center justify-center rounded-sm outline-none disabled:cursor-not-allowed disabled:text-muted-foreground max-md:size-11',
        className
      )}
      {...props}
    >
      <span
        data-slot='checkbox-box'
        className='flex size-full items-center justify-center rounded-[inherit] border border-input shadow-xs transition-shadow group-focus-visible/checkbox:border-ring group-focus-visible/checkbox:ring-[3px] group-focus-visible/checkbox:ring-ring/50 group-aria-invalid/checkbox:border-destructive group-aria-invalid/checkbox:ring-destructive/20 group-data-[state=checked]/checkbox:border-primary group-data-[state=checked]/checkbox:bg-primary group-data-[state=checked]/checkbox:text-primary-foreground group-disabled/checkbox:border-input group-disabled/checkbox:bg-muted group-disabled/checkbox:text-muted-foreground group-disabled/checkbox:group-data-[state=checked]/checkbox:border-input group-disabled/checkbox:group-data-[state=checked]/checkbox:bg-muted group-disabled/checkbox:group-data-[state=checked]/checkbox:text-muted-foreground group-data-[disabled]/checkbox:border-input group-data-[disabled]/checkbox:bg-muted group-data-[disabled]/checkbox:text-muted-foreground max-md:size-4'
      >
        <CheckboxPrimitive.Indicator
          data-slot='checkbox-indicator'
          className='flex items-center justify-center text-current transition-none'
        >
          <CheckIcon className='size-3.5' />
        </CheckboxPrimitive.Indicator>
      </span>
    </CheckboxPrimitive.Root>
  )
}

export { Checkbox }
