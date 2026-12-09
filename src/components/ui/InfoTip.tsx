import { InfoIcon } from './icons'
import { Tooltip } from './Tooltip'

export interface InfoTipProps {
  // The term explained, such as "Combine genes"; the button is "About {title}".
  readonly title: string
  // The explanation: a sentence or two of plain text.
  readonly children: string
}

// A small ⓘ beside a control's label that explains a term (plan 15.3-B). The
// explanation shows on hover and on keyboard focus, and a click or tap shows
// it until a second one, Escape or a press elsewhere, also where a tap does
// not focus the button (a11y-ui review ISS-021). It describes the button for
// screen readers.
export function InfoTip({ title, children }: InfoTipProps) {
  return (
    <Tooltip title={children} align="start" wide toggle>
      <button type="button" className="ui-info-tip" aria-label={`About ${title}`}>
        <InfoIcon />
      </button>
    </Tooltip>
  )
}
