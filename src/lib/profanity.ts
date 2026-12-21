/**
 * Subtitles never print a bad word: it becomes stars, letter for letter.
 *
 * Applied twice: when a line is recognised (before it is sent to the room or
 * translated, so no translator ever sees it) and again after translation (a
 * translator can produce one from a harmless-looking phrase).
 *
 * Matching is per word. English roots match inside a word ("fucking"), Tamil
 * and Hindi roots match at the start of a word, because both languages add
 * endings to a root. Kept deliberately to unambiguous words so that ordinary
 * speech is never starred.
 */

/** Roots that are offensive wherever they appear inside an English word. */
const LATIN_ANYWHERE = [
  'fuck', 'shit', 'bitch', 'bastard', 'asshole', 'motherf', 'dickhead', 'whore', 'slut',
  'nigg', 'faggot', 'wank', 'bollock', 'bullshit', 'dumbass', 'jackass', 'retard',
]

/** Whole English words only (they are parts of innocent words otherwise). */
const LATIN_WHOLE = ['cunt', 'cunts', 'ass', 'dick', 'cock', 'piss', 'crap', 'damn', 'prick', 'twat', 'arse', 'tits', 'boobs']

/**
 * Tamil and Hindi typed in English letters, as Whisper sometimes writes them
 * and as people type in chat. Matched at the start of a word.
 */
const ROMAN_START = [
  // Tamil
  'punda', 'pundai', 'oththa', 'thevidiya', 'thevudiya', 'sunni', 'koodhi', 'thayoli', 'ommala', 'oombu',
  // Hindi
  'chutiya', 'chutia', 'madarchod', 'behenchod', 'bhenchod', 'bhosdi', 'bhosad', 'gaand', 'gandu', 'lund', 'lauda',
  'lavda', 'harami', 'kamina',
]

/** Tamil script roots, matched at the start of a word. */
const TAMIL_START = ['புண்ட', 'ஓத்த', 'தேவடியா', 'தேவுடியா', 'சுன்னி', 'கூதி', 'ஓம்ப', 'தாயோளி']

/** Hindi (Devanagari) roots, matched at the start of a word. */
const HINDI_START = ['चुतिय', 'चूतिय', 'मादरचोद', 'बहनचोद', 'भेनचोद', 'भोसड', 'गांड', 'गाँड', 'गांडू', 'लंड', 'लौड', 'रंडी', 'हरामी', 'कमीन', 'चोद']

const STARTS = [...ROMAN_START, ...TAMIL_START, ...HINDI_START]

/** True if this one word (letters only, lower case) is offensive. */
function bad(word: string): boolean {
  if (!word) return false
  if (LATIN_WHOLE.includes(word)) return true
  if (LATIN_ANYWHERE.some((root) => word.includes(root))) return true
  return STARTS.some((root) => word.startsWith(root))
}

/** Replace every offensive word with stars of the same length. */
export function maskProfanity(text: string): string {
  if (!text) return text
  return text.replace(/[\p{L}\p{M}]+/gu, (word) => (bad(word.toLowerCase()) ? '*'.repeat([...word].length) : word))
}
