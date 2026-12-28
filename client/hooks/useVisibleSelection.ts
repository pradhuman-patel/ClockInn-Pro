'use client'

import { useEffect, useState } from 'react'

/** Keep the current tab in view without scrolling the page or moving focus. */
export function useVisibleSelection() {
  const [item, setItem] = useState<HTMLElement | null>(null)

  useEffect(() => {
    const strip = item?.closest<HTMLElement>('[data-selection-strip]')
    if (!strip || !item) return
    const reveal = () => {
      if (!strip.clientWidth || strip.scrollWidth <= strip.clientWidth) return
      const bounds = strip.getBoundingClientRect()
      const tab = item.getBoundingClientRect()
      if (tab.left < bounds.left + 4) strip.scrollLeft += tab.left - bounds.left - 4
      else if (tab.right > bounds.right - 4) strip.scrollLeft += tab.right - bounds.right + 4
    }
    reveal()
    const observer = new ResizeObserver(reveal)
    observer.observe(strip)
    observer.observe(item)
    return () => observer.disconnect()
  }, [item])

  return setItem
}
