/**
 * The bundled DeepSeek Harness skill for the EasyEDA Run API Gateway.
 *
 * The upstream AGENT-SKILL.md stays untouched in assets/; at registration time
 * we strip its YAML front matter and add a short DSH-specific preface so the
 * model knows the real (serverName-prefixed) MCP tool names.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

/**
 * The DSH-side skill name. It deliberately differs from the upstream skill
 * name (`easyeda-gateway`): DSH merges skill scopes by name and a same-name
 * entry from a nearer scope (for example a Claude Code skill that the Skills
 * Manager reports) shadows a global runtime skill. The MCP server name stays
 * `easyeda-gateway`.
 */
export const SKILL_NAME = 'easyeda-gateway-dsh'
export const SKILL_FILE = fileURLToPath(new URL('../assets/AGENT-SKILL.md', import.meta.url))

/** The 13 MCP tools exposed by easyeda-gateway 2.0.x. */
export const EDA_TOOL_NAMES = Object.freeze([
  'eda_context',
  'eda_api',
  'eda_project',
  'eda_library',
  'eda_call',
  'eda_script',
  'eda_pcb',
  'eda_schematic',
  'eda_check',
  'eda_export',
  'eda_task',
  'eda_view',
  'eda_order',
])

const SKILL_DESCRIPTION =
  '通过本地 Run API Gateway 的 MCP 服务操作嘉立创EDA专业版（EasyEDA Pro）：查看/编辑原理图与 PCB、检索并放置器件库、' +
  'DRC 与网表校验、导出 Gerber/BOM、截图与下单。用户说「打开嘉立创EDA」「连接立创EDA」「打开 EasyEDA」「桥接 EDA」，' +
  '或要操作 EasyEDA / 嘉立创EDA 的工程、原理图、PCB、封装时使用。'

/**
 * Minimal YAML front matter reader for the simple shape used by AGENT-SKILL.md
 * (scalar keys plus >- / | blocks). Not a general YAML parser.
 */
export function parseFrontMatter(text) {
  if (typeof text !== 'string' || !text.startsWith('---')) return { data: {}, body: text }
  const match = /^---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text)
  if (!match) return { data: {}, body: text }
  const data = {}
  const lines = match[1].split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const pair = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(line)
    if (!pair) continue
    const key = pair[1]
    let value = pair[2].trim()
    if (/^[>|][+-]?$/.test(value)) {
      const folded = value.startsWith('>')
      const collected = []
      while (i + 1 < lines.length && (/^[ \t]+/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
        i += 1
        collected.push(lines[i].trim())
      }
      const nonEmpty = collected.filter(Boolean)
      value = folded ? nonEmpty.join(' ') : collected.join('\n')
    } else if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    data[key] = value
  }
  return { data, body: text.slice(match[0].length) }
}

export function prefixedToolName(serverName, toolName) {
  return `mcp__${serverName}__${toolName}`
}

/**
 * Compose the DSH skill content (markdown) from the upstream skill file.
 */
export function buildSkillContent(upstreamText, serverName) {
  const { body } = parseFrontMatter(upstreamText)
  const names = EDA_TOOL_NAMES.map((name) => prefixedToolName(serverName, name))
  const preface = [
    '# Run API Gateway（DeepSeek Harness 版）',
    '',
    '> 本技能由 DSH 插件 `dsh-eda-gateway` 提供，网关通过本地 MCP 服务接入。',
    `> 以下 13 个工具已注册为 DeepSeek Harness 的 MCP 工具（实际工具名带 \`mcp__${serverName}__\` 前缀）：`,
    `> ${names.join('、')}。`,
    '> 下文用 `eda_context`、`eda_*` 等简称指代它们；调用时请使用上面带前缀的完整工具名。',
    '> DSH 已自动完成 MCP 注册，请直接调用 MCP 工具，无需按原文的 CLI、手动 HTTP 或编辑客户端配置的步骤操作。',
    '> 若连接有问题，先调用 `eda_gateway_status` 诊断工具查看网关状态与提示。',
    '',
    '---',
    '',
  ].join('\n')
  return `${preface}${body.replace(/^\r?\n+/, '')}`
}

/**
 * @param {{ serverName?: string, file?: string }} [options]
 * @returns {{ name: string, description: string, content: string, source: 'runtime', provider: string, invocation: { modelInvocable: boolean, userInvocable: boolean } }}
 */
export function buildSkillRegistration({ serverName = 'easyeda-gateway', file = SKILL_FILE } = {}) {
  const upstreamText = fs.readFileSync(file, 'utf8')
  const content = buildSkillContent(upstreamText, serverName)
  if (!content.trim()) throw new Error('the bundled easyeda-gateway skill file is empty')
  return {
    name: SKILL_NAME,
    description: SKILL_DESCRIPTION,
    content,
    source: 'runtime',
    provider: 'dsh-eda-gateway',
    invocation: { modelInvocable: true, userInvocable: true },
  }
}
