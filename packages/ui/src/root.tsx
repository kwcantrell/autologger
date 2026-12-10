// The one wrapper a variant app puts around its whole tree: the adapter for the shared views,
// the tooltip provider, and the shared tooltip and toast hosts that the patterns render into.

import type { ReactNode } from 'react';
import { Toast } from './patterns/Toast';
import { TooltipHost } from './patterns/Tooltip';
import { TooltipProvider } from './primitives/tooltip';
import { type UiAdapter, UiProvider } from './provider';

export function UiRoot({
  adapter,
  tooltipDelay = 400,
  children,
}: {
  /** The app's full adapter, defined at module scope (see provider.tsx). */
  adapter: UiAdapter;
  /** Milliseconds before a tooltip opens. */
  tooltipDelay?: number;
  children: ReactNode;
}) {
  return (
    <UiProvider adapter={adapter}>
      <TooltipProvider delay={tooltipDelay}>
        <Toast />
        <TooltipHost />
        {children}
      </TooltipProvider>
    </UiProvider>
  );
}
