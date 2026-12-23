import { createRoot } from 'react-dom/client'
import { NaiBreakdown } from '../../../../src/features/tutorials/NaiBreakdown'
import { StyleDeck } from '../../../../src/features/tutorials/StyleDeck'

export function styles(element, library, labels) {
  createRoot(element).render(
    <StyleDeck
      locale="zh"
      labels={labels}
      library={library}
      initial={location.hash.slice(1)}
      renderMedia={({ kind, file, title, poster }) =>
        kind === 'video' ? (
          <video
            key={file}
            controls
            preload="metadata"
            playsInline
            aria-label={title}
            poster={poster}
            src={file}
          />
        ) : (
          <img key={file} src={file} alt={title} loading="lazy" />
        )
      }
    />,
  )
}

const drafts = new Map()
let root

export function show(element, row, labels, samples, initial) {
  if (!root) root = createRoot(element)
  root.render(
    row ? (
      <NaiBreakdown
        key={row.id}
        row={row}
        drafts={drafts}
        labels={labels}
        samples={samples}
        initial={initial}
        renderImage={(src, alt) => <img key={src} src={src} alt={alt} />}
      />
    ) : null,
  )
}
