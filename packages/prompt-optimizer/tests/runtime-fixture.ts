/**
 * An installed dsh runtime for the link smoke: either a directory tree whose
 * `node_modules` holds the harness packages, or a desktop app archive that is
 * unpacked once under `.tmp/` and reused.
 */
import { statSync } from 'node:fs'
import { access, copyFile, cp, mkdir, mkdtemp, open, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

/** Where a runtime copy comes from. */
export interface RuntimePlan {
  /** Directory whose `node_modules` holds the runtime packages. */
  readonly root: string
  /** Desktop `app.asar` behind `root`, when the tree is unpacked from one. */
  readonly asar: string | undefined
}

/** One archive header entry, as the asar pickle encodes it. */
interface ArchiveEntry {
  readonly size: number
  readonly offset?: string
  readonly unpacked?: boolean
  readonly link?: string
  readonly files?: Record<string, ArchiveEntry>
}

const repoRoot = resolve(import.meta.dirname, '../../..')

/**
 * Read the environment: `DSH_RUNTIME_ROOT` names an unpacked runtime tree,
 * `DSH_RUNTIME_ASAR` a desktop app archive. An archive is keyed by size and
 * mtime so a new app build unpacks again.
 * @returns the plan, or undefined when neither variable is set (the smoke skips).
 */
export function planRuntime(): RuntimePlan | undefined {
  const direct = process.env.DSH_RUNTIME_ROOT
  if (direct !== undefined && direct !== '') return { root: resolve(direct), asar: undefined }
  const archive = process.env.DSH_RUNTIME_ASAR
  if (archive === undefined || archive === '') return undefined
  const asar = resolve(archive)
  const stats = statSync(asar)
  return { asar, root: join(repoRoot, '.tmp', 'dsh-runtime', `${stats.size}-${Math.floor(stats.mtimeMs)}`) }
}

/**
 * Materialize the runtime tree of {@link plan}, unpacking the archive once.
 * @param plan - the runtime location.
 */
export async function ensureRuntime(plan: RuntimePlan): Promise<void> {
  if (plan.asar === undefined) return
  const marker = join(plan.root, '.complete')
  if (await access(marker).then(() => true, () => false)) return
  await rm(plan.root, { recursive: true, force: true })
  await unpackArchive(plan.asar, plan.root)
  await writeFile(marker, `${new Date().toISOString()} ${plan.asar}\n`)
}

/** Runtime code an import can reach: scripts, manifests and data files the packages read. */
const RUNTIME_FILE = /\.(?:[cm]?js|json|wasm|ya?ml)$/u

async function unpackArchive(archive: string, destination: string): Promise<void> {
  const handle = await open(archive, 'r')
  try {
    const head = Buffer.alloc(16)
    await handle.read(head, 0, 16, 0)
    const json = Buffer.alloc(head.readUInt32LE(12))
    await handle.read(json, 0, json.length, 16)
    const header = JSON.parse(json.toString('utf8')) as ArchiveEntry
    const base = 8 + head.readUInt32LE(4)
    const prefix = 'dsh/node_modules/'
    const pending: Promise<void>[] = []
    const visit = (node: ArchiveEntry, path: string): void => {
      for (const [name, entry] of Object.entries(node.files ?? {})) {
        const child = path === '' ? name : `${path}/${name}`
        if (entry.files !== undefined) {
          visit(entry, child)
          continue
        }
        if (entry.link !== undefined || !child.startsWith(prefix) || !RUNTIME_FILE.test(child)) continue
        const target = join(destination, child.slice('dsh/'.length))
        // Native addons stay beside the archive; the rest reads straight out of it.
        pending.push(mkdir(dirname(target), { recursive: true }).then(async () => {
          if (entry.unpacked === true) await copyFile(`${archive}.unpacked/${child}`, target)
          else {
            const buffer = Buffer.alloc(entry.size)
            await handle.read(buffer, 0, entry.size, base + Number(entry.offset))
            await writeFile(target, buffer)
          }
        }))
      }
    }
    visit(header, '')
    await Promise.all(pending)
  } finally {
    await handle.close()
  }
}

/**
 * Lay out what a profile looks like to the built plugin: harness packages
 * resolve to the runtime copy, the plugin's regular dependencies to its own
 * install, and the built host and api packages are copied in so their bare
 * imports answer from this tree.
 * @param plan - the runtime location.
 * @returns the sandbox directory; the caller removes it.
 */
export async function buildSandbox(plan: RuntimePlan): Promise<string> {
  const sandbox = await mkdtemp(join(tmpdir(), 'dsh-prompt-optimizer-runtime-'))
  const source = join(plan.root, 'node_modules')
  const target = join(sandbox, 'node_modules')
  const linkType = process.platform === 'win32' ? 'junction' : 'dir'
  const link = async (from: string, to: string): Promise<void> => {
    await mkdir(dirname(to), { recursive: true })
    await symlink(from, to, linkType)
  }
  await mkdir(target, { recursive: true })
  for (const entry of await readdir(source)) {
    if (entry.startsWith('.')) continue
    const absolute = join(source, entry)
    if (!entry.startsWith('@')) {
      await link(absolute, join(target, entry))
      continue
    }
    for (const scoped of await readdir(absolute)) await link(join(absolute, scoped), join(target, entry, scoped))
  }
  const hostDir = join(repoRoot, 'packages', 'prompt-optimizer')
  const own = createRequire(join(hostDir, 'package.json'))
  for (const name of Object.keys(JSON.parse(await readFile(join(hostDir, 'package.json'), 'utf8')).dependencies as Record<string, string>)) {
    const to = join(target, name)
    await rm(to, { recursive: true, force: true })
    await link(dirname(own.resolve(`${name}/package.json`)), to)
  }
  for (const [directory, name] of [['prompt-optimizer', 'dsh-prompt-optimizer'], ['api-prompt-optimizer', 'dsh-api-prompt-optimizer']] as const) {
    const from = join(repoRoot, 'packages', directory)
    const to = join(target, '@yimiliya', name)
    await mkdir(to, { recursive: true })
    await copyFile(join(from, 'package.json'), join(to, 'package.json'))
    await cp(join(from, 'lib'), join(to, 'lib'), { recursive: true })
  }
  return sandbox
}
