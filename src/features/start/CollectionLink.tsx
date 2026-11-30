import type { MouseEvent, ReactNode } from 'react'
import { collectionLinkHref, isPlainLeftClick } from './datasetLibraryModel'

// A link that opens a collection. A plain click opens it in place, keeping
// the app loaded; a middle or modified click opens the link in a new tab.
export function CollectionLink({
  url,
  onOpen,
  className,
  title,
  children,
}: {
  readonly url: string
  readonly onOpen: (url: string) => void
  readonly className?: string | undefined
  readonly title?: string | undefined
  readonly children: ReactNode
}) {
  function handleClick(event: MouseEvent<HTMLAnchorElement>) {
    if (!isPlainLeftClick(event)) return

    event.preventDefault()
    onOpen(url)
  }

  return (
    <a
      className={className}
      href={collectionLinkHref(url, window.location.pathname)}
      title={title}
      onClick={handleClick}
    >
      {children}
    </a>
  )
}
