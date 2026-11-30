/**
 * The free keyless cloud routes answer 413 above 16,000 characters per request,
 * counting messages and tools together. These checks keep that ceiling honest:
 * a request that is too large must be trimmed before it is sent, without losing
 * the task, the tools, or the pairing between a tool call and its result.
 */

import {
  KEYLESS_CLASSIC_LIMIT,
  fitRequestToPromptLimit,
  measureRequestChars,
  promptCharLimit,
} from '../src/lib/providers.js'

let failures = 0
function check(name, condition, detail = '') {
  if (condition) console.log(`  PASS  ${name}`)
  else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

console.log('\n1. Only the free keyless routes carry a prompt ceiling')
{
  check('the classic route is capped at 16,000 characters',
    promptCharLimit('javelinclouddirect') === 16_000, String(promptCharLimit('javelinclouddirect')))
  check('the cloud proxy uses the same ceiling',
    promptCharLimit('javelincloud') === KEYLESS_CLASSIC_LIMIT)
  check('a keyed provider has no artificial cap', promptCharLimit('gemini') === Infinity)
  check('an unknown provider has no artificial cap', promptCharLimit('nope') === Infinity)
}

console.log('\n2. A request that already fits is sent unchanged')
{
  const messages = [
    { role: 'system', content: 'You are Javelin.' },
    { role: 'user', content: 'Hello' },
  ]
  const fitted = fitRequestToPromptLimit(messages, undefined, 16_000)
  check('nothing is trimmed', fitted.trimmed === false)
  check('every message survives', fitted.messages.length === 2)
  check('the measured size is under the ceiling', fitted.chars < 16_000, String(fitted.chars))
}

console.log('\n3. An oversized transcript is trimmed under the ceiling')
{
  const huge = 'x'.repeat(12_000)
  const messages = [
    { role: 'system', content: 'Operating rules for the agent.' },
    { role: 'user', content: 'Fix the Unity player controller.' },
    { role: 'assistant', content: huge },
    { role: 'tool', tool_call_id: 'call_1', content: huge },
    { role: 'assistant', content: 'Reading the scene.' },
    { role: 'user', content: 'Also fix the jump height.' },
  ]
  const fitted = fitRequestToPromptLimit(messages, undefined, 16_000)
  check('it is reported as trimmed', fitted.trimmed === true)
  check('the request now fits', fitted.chars <= 16_000, String(fitted.chars))
  check('the measured value matches the messages',
    measureRequestChars(fitted.messages, fitted.tools) === fitted.chars, `${measureRequestChars(fitted.messages, fitted.tools)} vs ${fitted.chars}`)
  check('the system prompt survives', fitted.messages[0].role === 'system' && fitted.messages[0].content.length > 0)
  check('the first user instruction (the task) survives',
    fitted.messages[1].content === 'Fix the Unity player controller.')
  check('the newest turn survives', fitted.messages.at(-1).content === 'Also fix the jump height.')
  check('messages are never dropped, so tool pairings stay valid',
    fitted.messages.length === messages.length, String(fitted.messages.length))
}

console.log('\n4. Tool schemas are compacted, never removed')
{
  const tools = Array.from({ length: 30 }, (_, index) => ({
    type: 'function',
    function: {
      name: `tool_${index}`,
      description: 'd'.repeat(600),
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'p'.repeat(400) },
        },
        required: ['path'],
      },
    },
  }))
  const messages = [{ role: 'user', content: 'Do the task.' }]
  const before = measureRequestChars(messages, tools)
  const fitted = fitRequestToPromptLimit(messages, tools, 16_000)
  check('the raw tool set really was too large', before > 16_000, String(before))
  check('every tool is still offered', fitted.tools.length === tools.length)
  check('tool names are untouched', fitted.tools.every((tool, index) => tool.function.name === `tool_${index}`))
  check('required arguments are untouched', fitted.tools.every((tool) => tool.function.parameters.required[0] === 'path'))
  check('the whole request now fits', fitted.chars <= 16_000, String(fitted.chars))
}

console.log('\n5. A provider without a ceiling is never trimmed')
{
  const messages = [{ role: 'user', content: 'y'.repeat(200_000) }]
  const fitted = fitRequestToPromptLimit(messages, undefined, promptCharLimit('gemini'))
  check('nothing is trimmed', fitted.trimmed === false)
  check('the content is intact', fitted.messages[0].content.length === 200_000)
}

console.log('\n6. One oversized message cannot force a 413')
{
  const messages = [
    { role: 'system', content: 'Operating rules. '.repeat(500) },
    { role: 'user', content: `Fix the build. ${'pasted file line\n'.repeat(5_000)}` },
  ]
  const fitted = fitRequestToPromptLimit(messages, undefined, 16_000)
  check('the raw request really was over the ceiling', measureRequestChars(messages) > 16_000)
  check('the request now fits', fitted.chars <= 16_000, String(fitted.chars))
  check('it fits with headroom for the provider\u2019s own accounting',
    fitted.chars <= Math.floor(16_000 * 0.9), String(fitted.chars))
  check('the start of the task is kept',
    fitted.messages[1].content.startsWith('Fix the build.'), fitted.messages[1].content.slice(0, 40))
  check('the message is marked as shortened',
    fitted.messages[1].content.includes('omitted to fit'))
}

console.log('\n7. An agent request with a full tool set and a long system prompt still fits')
{
  const messages = [
    { role: 'system', content: 'A'.repeat(10_304) },
    { role: 'system', content: 'Project map. '.repeat(200) },
    { role: 'user', content: 'Fix the Unity player controller and run the tests.' },
  ]
  const tools = Array.from({ length: 17 }, (_, index) => ({
    type: 'function',
    function: {
      name: `tool_${index}`,
      description: 'd'.repeat(300),
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'p'.repeat(120) } },
        required: ['path'],
      },
    },
  }))
  const fitted = fitRequestToPromptLimit(messages, tools, 16_000)
  check('the raw request really was over the ceiling', measureRequestChars(messages, tools) > 16_000)
  check('the request now fits with headroom', fitted.chars <= Math.floor(16_000 * 0.9), String(fitted.chars))
  check('every tool is still offered', fitted.tools.length === tools.length)
  check('required arguments survive', fitted.tools.every((tool) => tool.function.parameters.required[0] === 'path'))
  check('the tool contract keeps some prose', fitted.tools.some((tool) => tool.function.description))
  check('the task message survives intact',
    fitted.messages.at(-1).content === 'Fix the Unity player controller and run the tests.')
}

if (failures) {
  console.error(`\n${failures} check(s) failed\n`)
  process.exit(1)
}
console.log('\nAll prompt-budget checks passed.\n')
