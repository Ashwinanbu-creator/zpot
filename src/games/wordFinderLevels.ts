/**
 * Word Finder: ten fixed levels. The words never change; where they sit in the
 * grid is shuffled every single time a level starts, so a replay cannot be
 * done from memory.
 */
export type Level = {
  title: string
  size: number
  seconds: number
  /** Allowed directions: [dRow, dCol]. Later levels add backwards and diagonal-up. */
  dirs: [number, number][]
  words: string[]
}

const E: [number, number] = [0, 1]
const S: [number, number] = [1, 0]
const SE: [number, number] = [1, 1]
const NE: [number, number] = [-1, 1]
const W: [number, number] = [0, -1]
const N: [number, number] = [-1, 0]
const NW: [number, number] = [-1, -1]
const SW: [number, number] = [1, -1]
const FORWARD = [E, S, SE]
const MORE = [E, S, SE, NE]
const ALL = [E, S, SE, NE, W, N, NW, SW]

export const LEVELS: Level[] = [
  { title: 'Animals', size: 10, seconds: 150, dirs: FORWARD, words: ['ELEPHANT', 'GIRAFFE', 'DOLPHIN', 'PENGUIN', 'MONKEY', 'FROG', 'FOX'] },
  { title: 'Fruits', size: 11, seconds: 150, dirs: MORE, words: ['MANGO', 'PAPAYA', 'GUAVA', 'LYCHEE', 'APRICOT', 'COCONUT', 'KIWI', 'PLUM'] },
  { title: 'Space', size: 11, seconds: 165, dirs: MORE, words: ['GALAXY', 'NEBULA', 'COMET', 'ORBIT', 'SATURN', 'ECLIPSE', 'METEOR', 'PULSAR'] },
  { title: 'Music', size: 12, seconds: 180, dirs: ALL, words: ['VIOLIN', 'TABLA', 'FLUTE', 'VEENA', 'GUITAR', 'CELLO', 'TRUMPET', 'HARP', 'DRUM'] },
  { title: 'Weather', size: 12, seconds: 180, dirs: ALL, words: ['MONSOON', 'THUNDER', 'DRIZZLE', 'CYCLONE', 'BREEZE', 'HUMID', 'FROST', 'HAIL', 'FOG'] },
  { title: 'Science', size: 13, seconds: 200, dirs: ALL, words: ['ATOM', 'ENZYME', 'PHOTON', 'NEURON', 'ISOTOPE', 'GENOME', 'PLASMA', 'QUARK', 'OXYGEN', 'CELL'] },
  { title: 'Countries', size: 13, seconds: 210, dirs: ALL, words: ['INDIA', 'BHUTAN', 'NORWAY', 'MEXICO', 'KENYA', 'PERU', 'JAPAN', 'EGYPT', 'NEPAL', 'CHILE'] },
  { title: 'Computers', size: 14, seconds: 220, dirs: ALL, words: ['KERNEL', 'BINARY', 'CACHE', 'SERVER', 'PIXEL', 'SYNTAX', 'ROUTER', 'BACKUP', 'CURSOR', 'MODEM', 'BYTE'] },
  { title: 'Geography', size: 14, seconds: 230, dirs: ALL, words: ['PLATEAU', 'DELTA', 'GLACIER', 'ISTHMUS', 'CANYON', 'ESTUARY', 'TUNDRA', 'ATOLL', 'VOLCANO', 'FJORD', 'DUNE'] },
  { title: 'Tough words', size: 15, seconds: 240, dirs: ALL, words: ['ZEPHYR', 'QUIXOTIC', 'RHYTHM', 'SYZYGY', 'JUXTAPOSE', 'MNEMONIC', 'PSYCHE', 'KAYAK', 'ONYX', 'WALTZ', 'JINX', 'GLYPH'] },
]

export type Placed = { word: string; cells: [number, number][] }
export type Puzzle = { grid: string[][]; placed: Placed[] }

const rand = (n: number) => Math.floor(Math.random() * n)
function shuffled<T>(a: T[]): T[] {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) {
    const j = rand(i + 1)
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}

/** A fresh random puzzle for this level: new positions, directions and filler every time. */
export function makePuzzle(level: Level): Puzzle {
  for (let attempt = 0; attempt < 60; attempt++) {
    const n = level.size
    const grid: string[][] = Array.from({ length: n }, () => Array(n).fill(''))
    const placed: Placed[] = []
    let ok = true
    // Longest first: they are the hardest to fit.
    for (const word of [...level.words].sort((a, b) => b.length - a.length)) {
      let done = false
      for (let tries = 0; tries < 400 && !done; tries++) {
        const [dr, dc] = level.dirs[rand(level.dirs.length)]
        const r0 = rand(n)
        const c0 = rand(n)
        const cells: [number, number][] = []
        let fits = true
        for (let i = 0; i < word.length; i++) {
          const r = r0 + dr * i
          const c = c0 + dc * i
          if (r < 0 || c < 0 || r >= n || c >= n || (grid[r][c] && grid[r][c] !== word[i])) {
            fits = false
            break
          }
          cells.push([r, c])
        }
        if (!fits) continue
        cells.forEach(([r, c], i) => (grid[r][c] = word[i]))
        placed.push({ word, cells })
        done = true
      }
      if (!done) {
        ok = false
        break
      }
    }
    if (!ok) continue
    // Filler made from the same letters as the words, so nothing stands out.
    const pool = level.words.join('') + 'AEIOURSTLN'
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (!grid[r][c]) grid[r][c] = pool[rand(pool.length)]
    return { grid, placed: shuffled(placed) }
  }
  throw new Error('Could not build the puzzle')
}
