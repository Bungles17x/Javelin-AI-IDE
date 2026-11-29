const path = require('node:path')

// Extensions the editor and the agent snapshot treat as text. This is deliberately
// broad: the IDE is used for whatever the project is, not only web code. Unity is
// the biggest case — a Unity project is C# scripts plus YAML scenes, prefabs,
// materials and `.meta` files, none of which are `.js`. Unreal, Godot, .NET, Rust,
// Go, Python, mobile and shader files are covered for the same reason: a file the
// shell cannot read looks to the agent exactly like a file that does not exist.
const TEXT_EXTENSIONS = new Set([
  // Web
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.styl', '.vue', '.svelte', '.astro',
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts',
  // Application and systems languages
  '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.cs', '.fs', '.fsx', '.vb',
  '.java', '.kt', '.kts', '.scala', '.groovy', '.gradle', '.swift', '.m', '.mm', '.dart',
  '.go', '.rs', '.py', '.rb', '.php', '.pl', '.pm', '.lua', '.luau', '.r', '.jl',
  '.ex', '.exs', '.clj', '.cljs', '.hs', '.sol', '.zig', '.nim', '.d', '.pas',
  // Game engines: Unity, Unreal, Godot, shaders
  '.unity', '.prefab', '.asset', '.meta', '.mat', '.anim', '.controller', '.overridecontroller',
  '.physicmaterial', '.physicsmaterial2d', '.asmdef', '.asmref', '.uxml', '.uss', '.tss',
  '.shader', '.cginc', '.hlsl', '.glsl', '.frag', '.vert', '.compute', '.shadergraph',
  '.shadersubgraph', '.gdshader', '.gd', '.tscn', '.tres', '.godot', '.import',
  '.uproject', '.uplugin', '.ini',
  // Data, config, build and docs
  '.json', '.jsonl', '.jsonc', '.yml', '.yaml', '.toml', '.xml', '.xsd', '.xslt', '.plist',
  '.csv', '.tsv', '.md', '.mdx', '.txt', '.log', '.lock', '.env', '.properties', '.cfg', '.conf',
  '.sql', '.graphql', '.gql', '.proto', '.prisma', '.tf', '.tfvars', '.hcl',
  '.csproj', '.fsproj', '.vbproj', '.sln', '.slnx', '.props', '.targets', '.resx',
  '.sh', '.bash', '.zsh', '.fish', '.ps1', '.psm1', '.bat', '.cmd',
  '.svg', '.rbxlx', '.rbxmx',
])

function supportsTextFile(filePath) {
  const extension = path.extname(filePath).toLowerCase()
  return !extension || TEXT_EXTENSIONS.has(extension)
}

module.exports = { supportsTextFile }