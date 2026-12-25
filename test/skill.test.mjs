import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  EDA_TOOL_NAMES,
  SKILL_FILE,
  SKILL_NAME,
  buildSkillContent,
  buildSkillRegistration,
  parseFrontMatter,
  prefixedToolName,
} from '../src/skill.js'

const upstream = fs.readFileSync(SKILL_FILE, 'utf8')

test('the upstream skill file is the expected 13-tool document', () => {
  const { data, body } = parseFrontMatter(upstream)
  assert.equal(data.name, 'easyeda-gateway')
  assert.ok(data.description.length > 60)
  assert.match(body.trimStart(), /^# Run API Gateway/)
  for (const name of EDA_TOOL_NAMES) assert.ok(upstream.includes(name), name)
  assert.equal(EDA_TOOL_NAMES.length, 13)
  assert.ok(upstream.includes('EDA_NOT_CONNECTED'))
})

test('EDA_TOOL_NAMES is exactly the set of eda_* tool names in the upstream skill', () => {
  const mentioned = [...new Set(upstream.match(/\beda_[a-z0-9_]+\b/g) ?? [])].sort()
  assert.deepEqual(mentioned, [...EDA_TOOL_NAMES].sort())
})

test('parseFrontMatter handles folded and literal blocks', () => {
  const parsed = parseFrontMatter('---\nname: demo\ndescription: >-\n  first line\n  second line\nliteral: |\n  a\n  b\n---\nbody\n')
  assert.equal(parsed.data.name, 'demo')
  assert.equal(parsed.data.description, 'first line second line')
  assert.equal(parsed.data.literal, 'a\nb')
  assert.equal(parsed.body, 'body\n')
  assert.deepEqual(parseFrontMatter('no front matter').data, {})
})

test('buildSkillContent strips front matter and prepends DSH tool names', () => {
  const content = buildSkillContent(upstream, 'my-eda')
  assert.ok(content.startsWith('# Run API Gateway（DeepSeek Harness 版）'))
  assert.ok(!content.includes('\nname: easyeda-gateway\n'))
  assert.ok(content.includes('mcp__my-eda__eda_context'))
  for (const name of EDA_TOOL_NAMES) assert.ok(content.includes(prefixedToolName('my-eda', name)), name)
  // The original body (including its CLI examples) is preserved after the preface.
  assert.ok(content.includes('## 4. 连接与排错'))
  assert.ok(content.includes('bridge.mjs'))
  assert.ok(content.includes('eda_gateway_status'))
})

test('buildSkillRegistration returns a DSH runtime registration', () => {
  const registration = buildSkillRegistration({ serverName: 'custom-eda' })
  assert.equal(registration.name, SKILL_NAME)
  assert.equal(SKILL_NAME, 'easyeda-gateway-dsh')
  assert.equal(registration.source, 'runtime')
  assert.equal(registration.provider, 'dsh-eda-gateway')
  assert.deepEqual(registration.invocation, { modelInvocable: true, userInvocable: true })
  assert.ok(registration.description.includes('嘉立创EDA'))
  assert.ok(registration.content.includes('mcp__custom-eda__eda_context'))
})

test('the DSH skill name differs from the upstream/Claude skill name', () => {
  assert.notEqual(SKILL_NAME, parseFrontMatter(upstream).data.name)
})
