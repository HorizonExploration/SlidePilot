import { AgentError, modelFromEnv } from '../src/index.ts'

try {
  const reply = await modelFromEnv().complete({
    stage: 'plan',
    system: 'Reply with exactly one JSON object: {"ok":true}',
    input: { task: 'Connection test' },
    schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }
  }, new AbortController().signal)
  if (!reply || typeof reply !== 'object' || !('ok' in reply) || reply.ok !== true) {
    throw new AgentError('INVALID_OUTPUT', 'API 已响应，模型未按要求返回测试结果')
  }
  console.log('API 连接、鉴权和 JSON 响应检查通过。')
} catch (error) {
  console.error(error instanceof AgentError ? error.code + ' ' + error.message : 'API 检查失败')
  process.exitCode = 1
}
