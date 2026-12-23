import assert from 'node:assert/strict'
import { build } from 'esbuild'

const { outputFiles } = await build({
  stdin: { contents: "export * from './src/lib/localCaptions'; export * from './src/lib/captions'", resolveDir: process.cwd() },
  format: 'esm', bundle: true, write: false,
})
const { localCaptionsSupported, CaptionEngine } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'))
let recognizer
globalThis.window = globalThis
Object.assign(globalThis, {
  bell: { platform: 'web', speech: { open: async () => false } },
  MediaStreamTrackProcessor: class {},
  webkitSpeechRecognition: class {
    start() { recognizer = this }
    abort() {}
  },
  clearTimeout,
})
assert.equal(localCaptionsSupported(), false)
const lines = []
const web = new CaptionEngine({ lang: 'ta-IN', onResult: (...args) => lines.push(args), onUnavailable: assert.fail })
web.start()
assert.equal(recognizer.lang, 'ta-IN')
for (const isFinal of [false, true]) {
  recognizer.onresult({ resultIndex: 0, results: [{ 0: { transcript: 'வணக்கம்' }, isFinal }] })
}
assert.deepEqual(lines, [['வணக்கம்', false], ['வணக்கம்', true]])
web.stop()
assert.equal(recognizer.onresult, null)
window.bell.platform = 'darwin'
assert.equal(localCaptionsSupported(), true)
delete window.MediaStreamTrackProcessor
assert.equal(localCaptionsSupported(), false)
console.log('Caption routing and browser results passed')
