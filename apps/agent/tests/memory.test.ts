import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ChatSession } from '../src/chat.ts'
import { MemoryManager } from '../src/memory.ts'
import type { Model } from '../src/model.ts'

test('one page survives resume and contributes only design signals to a new chat',async t=>{
  const outputRoot=await mkdtemp(join(tmpdir(),'slidepilot-memory-'))
  t.after(()=>rm(outputRoot,{recursive:true,force:true}))
  const seen:string[]=[]
  const model:Model={locality:'local',async complete({stage,input}){
    const {sources,designMemory}=input as {sources:{sourceId:string}[],designMemory:unknown}
    if(stage==='plan'){
      seen.push(JSON.stringify(designMemory))
      return {action:'plan',theme:'minimal',pageCount:1,pages:[
        {title:'耗时对比',goal:'比较耗时',layout:'chart',sourceIds:[sources[0]!.sourceId]}]}
    }
    if(stage==='generate')return {kind:'bar',metric:'耗时',unit:'秒',labels:['甲','乙'],values:[1,2],takeaway:'甲耗时较短'}
    if(stage==='intent')return {action:'feedback',page:1,kind:'learn'}
    throw Error('Unexpected model call')
  }}
  const first=new ChatSession({outputRoot,model})
  await first.send('/prefer minimal 上文下图')
  await first.send('/add 私有材料甲耗时1秒，乙耗时2秒。')
  await first.send('用一页图表汇报组会')
  await first.send('/confirm')
  assert.equal(first.state.deck.slides[0]?.designHint?.arrange,'above')
  const hint=first.state.deck.slides[0]?.designHint
  assert.ok(hint)
  const cases=await new MemoryManager(outputRoot).cases({theme:'minimal',text:'耗时对比 比较耗时',layout:'chart'})
  assert.ok(cases.some(c=>c.id===hint.caseId && c.types.includes('chart') && c.pages.includes(c.focus)))
  const second=new ChatSession({outputRoot,model})
  await second.send('/resume '+first.id)
  assert.deepEqual(second.state.deck.slides[0]?.designHint,hint)
  await second.send('/rate 1 9')
  await second.send('以后参考第一页的设计')
  const memory=new MemoryManager(outputRoot)
  const votes=memory.list().filter(e=>e.kind==='feedback')
  assert.equal(votes.length,1)
  assert.doesNotMatch(JSON.stringify(memory.list()),/私有材料/)
  await second.send('/new')
  await second.send('/add 甲耗时1秒，乙耗时2秒。')
  await second.send('制作一页组会汇报')
  assert.match(seen[1]!,/上文下图/)
  assert.match(seen[1]!,/"advice":"prefer"/)
  await second.send('/forget '+votes[0]!.id)
  assert.equal(memory.planning('minimal').experiences.length,0)
})
