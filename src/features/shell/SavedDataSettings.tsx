import { useEffect, useId, useRef, useState } from 'react'
import { Button, Switch } from '../../components/ui'
import {
  readKeepPythonHistory,
  clearPythonHistory,
  writeKeepPythonHistory,
} from '../python/pythonHistory'
import { localStorageOrNull } from '../start/recentDatasets'
import {
  clearSavedData,
  SAVED_DATA_SUMMARY,
  type SavedDataTargets,
} from './savedDataModel'

interface SavedDataSettingsProps {
  // What to delete and where it is kept; the browser's, unless a test gives
  // others.
  readonly targets?: SavedDataTargets | undefined
}

function localStorageOf(targets: SavedDataTargets | undefined): Storage | null {
  return targets === undefined ? localStorageOrNull() : targets.local
}

// Settings' saved data: whether the Python console keeps its inputs, and
// Clear Saved Data, which asks once before it deletes (Clear, then Cancel).
export function SavedDataSettings({ targets }: SavedDataSettingsProps) {
  const [keepHistory, setKeepHistory] = useState(() =>
    readKeepPythonHistory(localStorageOf(targets)),
  )
  const [confirming, setConfirming] = useState(false)
  const [clearing, setClearing] = useState(false)
  const [message, setMessage] = useState('')
  const descriptionId = useId()
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  function changeKeepHistory(keep: boolean) {
    const local = localStorageOf(targets)
    writeKeepPythonHistory(keep, local)
    // Turning it off forgets what was kept.
    if (!keep) clearPythonHistory(local)
    setKeepHistory(keep)
  }

  function clear() {
    setClearing(true)
    void clearSavedData(targets).then((result) => {
      if (!mounted.current) return
      setClearing(false)
      setConfirming(false)
      setMessage(result)
    })
  }

  return (
    <div className="shell-setting-field">
      <Switch
        title="Keep what you run in the Python console for your next visit to this browser"
        label="Keep Python history"
        checked={keepHistory}
        onChange={changeKeepHistory}
      />
      {confirming ? (
        <>
          <span id={descriptionId} className="ui-field-value">
            Delete what this app saved in this browser? {SAVED_DATA_SUMMARY} Other
            sites&apos; data is kept.
          </span>
          <div className="ui-field-row">
            <Button
              variant="danger"
              title="Delete the saved data now"
              disabled={clearing}
              aria-describedby={descriptionId}
              onClick={clear}
            >
              Clear
            </Button>
            <Button
              title="Keep the saved data"
              disabled={clearing}
              onClick={() => {
                setConfirming(false)
              }}
            >
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <Button
          title={`Delete what this app saved in this browser: ${SAVED_DATA_SUMMARY}`}
          onClick={() => {
            setMessage('')
            setConfirming(true)
          }}
        >
          Clear Saved Data
        </Button>
      )}
      <span role="status" className="ui-field-value">
        {message}
      </span>
    </div>
  )
}
