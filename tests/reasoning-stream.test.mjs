/**
 * A model's reasoning channel is streamed separately from its answer. It must
 * reach the UI, survive as one block, and never be mixed into the reply text.
 */
import { readStream } from '../src/lib/providers.js'

let failures = 0
function check(name, condition, detail = '') {
  if (condition) console.log(`  PASS  ${name}`)
  else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function sse(chunks) {
  const body = chunks.map((chunk) => `data: ${JSON.stringify({ choices: [chunk] })}\n\n`).join('') + 'data: [DONE]\n\n'
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
}

console.log('\n1. reasoning_content streams to its own channel')
const thoughts = []
const tokens = []
const result = await readStream(
  sse([
    { delta: { reasoning_content: 'The user claims' } },
    { delta: { reasoning_content: ' the parser drops reasoning.' } },
    { delta: { content: 'Fixed it.' }, finish_reason: 'stop' },
  ]),
  { onToken: (delta) => tokens.push(delta), onReasoning: (delta) => thoughts.push(delta) },
)
check('each reasoning delta is forwarded', thoughts.join('') === 'The user claims the parser drops reasoning.', thoughts.join(''))
check('the whole trace is assembled on the result', result.reasoning === 'The user claims the parser drops reasoning.', result.reasoning)
check('the answer is untouched', result.content === 'Fixed it.' && tokens.join('') === 'Fixed it.', `${result.content}|${tokens.join('')}`)

console.log('\n2. the other common keys are understood')
const aliases = await readStream(
  sse([
    { delta: { reasoning: 'step one. ' } },
    { delta: { thinking: 'step two.' } },
    { delta: { content: 'answer' }, finish_reason: 'stop' },
  ]),
)
check('reasoning and thinking keys both land in the trace', aliases.reasoning === 'step one. step two.', aliases.reasoning)
check('an answerless reasoning turn is not treated as the reply', aliases.content === 'answer', aliases.content)

console.log('\n3. a stream without reasoning is unchanged')
const plain = await readStream(sse([{ delta: { content: 'just text' }, finish_reason: 'stop' }]))
check('no reasoning means an empty trace', plain.reasoning === '', plain.reasoning)
check('plain answers still stream normally', plain.content === 'just text')

if (failures) {
  console.error(`\n${failures} reasoning stream check(s) failed.`)
  process.exit(1)
}
console.log('\nALL REASONING STREAM CHECKS PASSED\n')
