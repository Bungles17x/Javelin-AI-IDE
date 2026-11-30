/**
 * The agent re-indexes the project after every write. Re-parsing the whole project
 * for a one-line edit is what made editing feel slow on a large workspace, so a
 * change now re-parses only the files that changed. These checks prove the cheap
 * path produces exactly the same index as a full rebuild.
 */

import { VirtualWorkspace } from '../src/lib/virtualWorkspace.js'
import {
  buildWorkspaceIndex,
  patchWorkspaceIndex,
  refreshProjectIndex,
} from '../src/engine/projectIndex.js'

let failures = 0
function check(name, condition, detail = '') {
  if (condition) console.log(`  PASS  ${name}`)
  else {
    failures++
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

/** A stable, comparable projection of everything the agent reads from the index. */
function project(index) {
  const sorted = (entries) => entries.slice().sort((a, b) => String(a).localeCompare(String(b)))
  return JSON.stringify({
    files: sorted([...index.files.entries()]),
    symbols: sorted([...index.symbols.entries()]),
    languages: sorted([...index.languages.entries()]),
    imports: sorted([...index.imports.entries()]),
    dependents: sorted([...index.dependents.entries()]),
    directories: sorted([...index.directories.entries()]),
    frameworks: index.frameworks,
    entryPoints: index.entryPoints,
    packageNames: index.packageNames,
    packageManager: index.packageManager,
    packageInfo: index.packageInfo,
    scripts: index.scripts,
    totalLines: index.totalLines,
  })
}

const baseFiles = {
  'package.json': JSON.stringify({ name: 'demo', scripts: { test: 'node --test' }, dependencies: { react: '^18' } }),
  'src/app.js': "import { helper } from './helper.js'\n\nexport function start() {\n  return helper()\n}\n",
  'src/helper.js': 'export function helper() {\n  return 1\n}\n',
  'src/orphan.js': 'export const orphan = true\n',
}

console.log('\n1. An edited file is re-indexed without touching the rest')
{
  const workspace = new VirtualWorkspace(baseFiles)
  const full = buildWorkspaceIndex(workspace.toJSON())
  const changed = ['src/helper.js']
  const content = 'export function helper() {\n  return 2\n}\n\nexport function extra() {\n  return 3\n}\n'
  workspace.write('src/helper.js', content, true)
  const patched = patchWorkspaceIndex(full, workspace.toJSON(), changed)

  check('the patched index matches a full rebuild', project(patched) === project(buildWorkspaceIndex(workspace.toJSON())))
  check('the new symbol is indexed', (patched.symbols.get('extra') ?? []).some((entry) => entry.path === 'src/helper.js'))
  check('the changed file is not parsed twice', (patched.symbols.get('helper') ?? []).filter((entry) => entry.path === 'src/helper.js').length === 1)
  check('an unchanged file keeps its previous entry', patched.files.get('src/app.js') === full.files.get('src/app.js'))
  check('line totals follow the change', patched.totalLines === buildWorkspaceIndex(workspace.toJSON()).totalLines)
}

console.log('\n2. A new file is added and its imports resolved')
{
  const workspace = new VirtualWorkspace(baseFiles)
  const full = buildWorkspaceIndex(workspace.toJSON())
  workspace.write('src/feature.js', "import { helper } from './helper.js'\n\nexport function feature() {\n  return helper() + 1\n}\n")
  const changed = ['src/feature.js']
  const patched = patchWorkspaceIndex(full, workspace.toJSON(), changed)

  check('the patched index matches a full rebuild', project(patched) === project(buildWorkspaceIndex(workspace.toJSON())))
  check('the new file has a file entry', patched.files.has('src/feature.js'))
  check('its relative import resolved', (patched.imports.get('src/feature.js') ?? [])[0]?.resolved === 'src/helper.js')
  check('the imported file lists the new dependent', (patched.dependents.get('src/helper.js') ?? []).includes('src/feature.js'))
  check('the javascript language count grew', patched.languages.get('javascript') === 4)
}

console.log('\n3. A deleted file leaves no stale symbols or dependents')
{
  const workspace = new VirtualWorkspace(baseFiles)
  const full = buildWorkspaceIndex(workspace.toJSON())
  workspace.delete('src/helper.js')
  const patched = patchWorkspaceIndex(full, workspace.toJSON(), ['src/helper.js'])

  check('the patched index matches a full rebuild', project(patched) === project(buildWorkspaceIndex(workspace.toJSON())))
  check('the deleted file is gone', !patched.files.has('src/helper.js'))
  check('its symbols are gone', !patched.symbols.has('helper'))
  check('nothing is listed as importing it any more', !patched.dependents.has('src/helper.js'))
}

console.log('\n4. package.json changes update scripts and the detected stack')
{
  const workspace = new VirtualWorkspace(baseFiles)
  const full = buildWorkspaceIndex(workspace.toJSON())
  workspace.write('package.json', JSON.stringify({ name: 'demo', scripts: { build: 'vite build' }, dependencies: { vue: '^3' } }), true)
  const patched = patchWorkspaceIndex(full, workspace.toJSON(), ['package.json'])

  check('the patched index matches a full rebuild', project(patched) === project(buildWorkspaceIndex(workspace.toJSON())))
  check('scripts come from the new package.json', Boolean(patched.scripts.build) && !patched.scripts.test)
  check('the detected stack is current', patched.frameworks.includes('Vue') && !patched.frameworks.includes('React'))
}

console.log('\n5. refreshProjectIndex uses the change list it is given')
{
  const workspace = new VirtualWorkspace(baseFiles)
  const memory = { projectIndex: buildWorkspaceIndex(workspace.toJSON()) }
  const before = memory.projectIndex.files.get('src/app.js')
  workspace.write('src/orphan.js', 'export const orphan = 2\n', true)
  const refreshed = refreshProjectIndex(memory, workspace, ['src/orphan.js'])

  check('the refresh returns the new index', refreshed === memory.projectIndex)
  check('the changed file was re-parsed', refreshed.files.get('src/orphan.js') !== before)
  check('the result is complete', project(refreshed) === project(buildWorkspaceIndex(workspace.toJSON())))
}

console.log('\n6. Without a change list the index is rebuilt in full')
{
  const workspace = new VirtualWorkspace(baseFiles)
  const memory = { projectIndex: buildWorkspaceIndex(workspace.toJSON()) }
  workspace.write('src/orphan.js', 'export const orphan = 2\n', true)
  const refreshed = refreshProjectIndex(memory, workspace)

  check('the result still matches a full rebuild', project(refreshed) === project(buildWorkspaceIndex(workspace.toJSON())))
}

if (failures) {
  console.error(`\n${failures} check(s) failed\n`)
  process.exit(1)
}
console.log('\nAll incremental-index checks passed.\n')
