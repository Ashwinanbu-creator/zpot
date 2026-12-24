/** Letters and digits only, upper-case — what the server matches on. */
export const cleanCode = (raw: string) => raw.replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 8)

/** Accepts a pasted invite (with its link) as well as a typed code. */
function fromPaste(raw: string) {
  const fromLink = raw.match(/[?&]code=([a-z0-9-]+)/i)?.[1]
  if (fromLink) return cleanCode(fromLink)
  const labelled = raw.match(/code:\s*([a-z0-9-]+)/i)?.[1]
  return cleanCode(labelled ?? raw)
}

/** ABCD-EFGH while typing, so a code read off a board is easy to check. */
const pretty = (c: string) => (c.length > 4 ? `${c.slice(0, 4)}-${c.slice(4)}` : c)

export function CodeInput({ id, value, onChange }: { id?: string; value: string; onChange: (code: string) => void }) {
  return (
    <input id={id} className="zm-code-input" value={pretty(value)} placeholder="ABCD-EFGH"
      autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} inputMode="text"
      onChange={(e) => onChange(cleanCode(e.target.value))}
      onPaste={(e) => {
        e.preventDefault()
        onChange(fromPaste(e.clipboardData.getData('text')))
      }} />
  )
}
