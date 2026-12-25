import { execFileSync } from 'node:child_process'
const [pkg] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { encoding: 'utf8' }))
const files = new Set(pkg.files.map(f => f.path))
// Only the release has every machine's light helper (#3811).
if (process.env.AGENTX_CHECK_MCP_HELPER) for (const machine of ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64']) {
  const path = `bin/mcp-helper/${machine}/agentx-mcp-helper`
  const file = pkg.files.find(f => f.path === path)
  if (!file || !(file.mode & 0o111)) throw new Error(`Missing or not executable: ${path}`)
}
for (const required of ['dist/cli.js', 'dist/web/hub/manifest.json', 'scripts/postinstall.mjs', 'apps/mac-voice/build.sh', 'apps/mac-voice/Resources/Info.plist', 'apps/mac-helper/build.sh', 'apps/mac-helper/Resources/AppIcon.png', 'apps/desktop/package.json', 'apps/desktop/package-lock.json', 'apps/desktop/tsconfig.json', 'apps/desktop/src/main.ts', 'apps/desktop/build/icon.png', 'apps/desktop/LICENSE.orca']) {
  if (!files.has(required)) throw new Error(`Missing package file: ${required}`)
}
for (const file of files) {
  if (/(^|\/)(\.env(?:\..*)?|agentx\.json|\.agentx|\.agentx-demo|notes|output)(\/|$)/.test(file))
    throw new Error(`Runtime/private file in package: ${file}`)
}
console.log(`Verified ${files.size} packed files for ${pkg.name}@${pkg.version}`)
