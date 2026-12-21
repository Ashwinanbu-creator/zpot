/**
 * Put the subtitle models inside the project, so every Bell build carries them.
 *
 * Whisper (speech → text), Silero (is anybody speaking?) and NLLB (translation)
 * ship in the app's Resources/models folder. Anyone who installs Bell has
 * working subtitles with no download, and offline too.
 *
 * Files are copied from this Mac's own model cache when it has them, and
 * downloaded from Hugging Face otherwise. Run: npm run models
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'models')
const userData = path.join(os.homedir(), 'Library', 'Application Support', 'Bell')

const MODELS = [
  {
    repo: 'onnx-community/whisper-small',
    cache: 'caption-models',
    files: [
      'config.json',
      'generation_config.json',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
    ],
  },
  // Films: slower but far more accurate (Tamil especially). Read ahead of the
  // picture, so its speed never shows. Live class speech keeps whisper-small.
  {
    repo: 'onnx-community/whisper-large-v3-turbo',
    cache: 'caption-models',
    files: [
      'config.json',
      'generation_config.json',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
    ],
  },
  { repo: 'onnx-community/silero-vad', cache: 'caption-models', files: ['onnx/model.onnx'] },
  {
    repo: 'Xenova/nllb-200-distilled-600M',
    cache: 'translation-models',
    files: [
      'config.json',
      'generation_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx',
    ],
  },
]

let copied = 0
let downloaded = 0
for (const m of MODELS) {
  for (const file of m.files) {
    const target = path.join(root, m.repo, file)
    if (fs.existsSync(target) && fs.statSync(target).size > 0) continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    const cached = path.join(userData, m.cache, m.repo, file)
    if (fs.existsSync(cached) && fs.statSync(cached).size > 0) {
      fs.copyFileSync(cached, target)
      copied++
      continue
    }
    const url = `https://huggingface.co/${m.repo}/resolve/main/${file}`
    process.stdout.write(`downloading ${m.repo}/${file} … `)
    const res = await fetch(url)
    if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
    fs.writeFileSync(target + '.part', Buffer.from(await res.arrayBuffer()))
    fs.renameSync(target + '.part', target)
    downloaded++
    console.log('done')
  }
}
console.log(`models ready in ${root} (${copied} copied, ${downloaded} downloaded)`)
