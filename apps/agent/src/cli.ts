import { readFileSync } from 'node:fs'
import { AgentError, SlideAgent } from './index.ts'

try {
  const { project, request } = JSON.parse(readFileSync(process.argv[2] ?? 0, 'utf8').replace(/^\uFEFF/, ''))
  const agent = new SlideAgent({
    onEvent: event => console.error(JSON.stringify(event))
  })
  agent.open(project)
  const result = await agent.run(request)
  console.log(JSON.stringify(result, null, 2))
} catch (error) {
  const failure = error instanceof AgentError
    ? { code: error.code, message: error.message }
    : { code: 'CLI_ERROR', message: '请检查输入路径、JSON 格式及模型配置' }
  console.error(JSON.stringify(failure))
  process.exitCode = 1
}
