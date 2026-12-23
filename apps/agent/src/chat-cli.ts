import { createInterface } from 'node:readline'
import { stripVTControlCharacters } from 'node:util'
import { AgentError } from './protocol.ts'
import { ChatSession, help } from './chat.ts'

const print=(message:string)=>console.log(stripVTControlCharacters(message).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g,' '))
const chat=new ChatSession({progress:print})
const lines=createInterface({input:process.stdin,output:process.stdout,crlfDelay:Infinity,prompt:'你 > '})
const prompt=()=>{ if(process.stdin.isTTY) lines.prompt() }
print('SlidePilot · 输入 /help 查看命令，/resume 恢复上次会话。')
print('没有素材时会自动提取关键词检索公开论文。/web off 关闭检索。模型 API 将收到需求和相关素材。')
print('偏好与反馈保存在 output/memory.sqlite，相关设计建议会随生成请求发给模型。输入 /memory 查看。')
print('会话含素材和文稿，自动保存在 output/chat。按 Ctrl+C 可退出。')
print(help.split('\n')[0]!)
prompt()
for await(const line of lines){
  if(['/exit','退出','/quit'].includes(line.trim())) break
  try {
    const reply=await chat.send(line)
    if(reply) print(reply)
  } catch(error) {
    if(error instanceof AgentError) print(error.code+' · '+error.message)
    else if(error instanceof SyntaxError) print('JSON 格式无效。')
    else print(error instanceof Error?error.message:'请求失败。')
    const state=chat.state
    if(state.outline && state.deck.slides.length<state.outline.pages.length)
      print('当前进度已保留。输入 /confirm 从第 '+(state.deck.slides.length+1)+' 页继续。')
    if(!process.stdin.isTTY) process.exitCode=1
  }
  prompt()
}
lines.close()
