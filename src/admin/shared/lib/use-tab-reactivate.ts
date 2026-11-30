import { useEffect, useRef } from "react";

/**
 * Admin tabs stay mounted (hidden) after their first visit. This runs `onReactivate`
 * each time a tab becomes visible again (not on first mount), so it can refresh
 * quietly instead of remounting with a spinner.
 */
export function useTabReactivate(isActive: boolean | undefined, onReactivate: () => void) {
  const wasActive = useRef(isActive !== false);
  const callback = useRef(onReactivate);
  callback.current = onReactivate;

  useEffect(() => {
    const active = isActive !== false;
    if (active && !wasActive.current) {
      callback.current();
    }
    wasActive.current = active;
  }, [isActive]);
}
