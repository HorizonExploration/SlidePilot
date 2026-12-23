import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {z} from 'zod'
import JSZip from 'jszip'
import {ProjectSession,documentSchema,exportDeck,select,type Model} from '../src/index.ts'

if(process.argv.slice(2).join(' ')!=='--offline')throw Error('请指定 --offline。真实模型需独立评测。')
const read=(path:string)=>JSON.parse(readFileSync(new URL(path,import.meta.url),'utf8'))
const doc=documentSchema.parse(read('../../../packages/slide-ir/fixtures/document.json'))
const cases=z.array(z.strictObject({
  id:z.string(),input:z.string().min(1),initial:z.string(),terminal:z.string(),allow:z.string(),
  value:z.union([z.boolean(),z.number(),z.string()]).optional(),protect:z.string(),rule:z.string()
})).length(30).parse(read('./cases.json'))
assert.equal(new Set(cases.map(c=>c.id)).size,30)
const base={schema:'slidepilot.task/1',mode:'edit',projectId:doc.projectId,baseRevision:doc.revision,origin:{client:'cli'}}
const group={slideId:'s2',blockId:'results'}
const columns={...base,target:group,intent:{kind:'instruction',text:'改成三列'}}
type Case=typeof cases[number]

async function trial(c:Case){
  const {id}=c
  // Only formal task execution is measured here. The language router and real models are separate trials.
  const calls:string[]=[]
  const model:Model={locality:'local',async complete(call){
    calls.push(call.stage)
    if(id==='A04')return {title:'错项',itemIndex:0}
    if(['E03','E04','E05'].includes(id)){
      const {writable}=call.input as {writable:{title:string}}
      return {title:'检索'+writable.title}
    }
    throw Error('unexpected inference')
  }}
  const dir=mkdtempSync(join(tmpdir(),'slidepilot-trial-'))
  const open=()=>new ProjectSession(doc,{model,database:join(dir,'trial.sqlite')})
  let s=open()
  async function draft(task:unknown){
    const d=await s.run(task)
    assert.ok('draftId' in d)
    assert.deepEqual(s.read(),doc)
    const {requestId,baseRevision,draftId,renderId}=d
    return {d,confirm:{requestId,baseRevision,draftId,renderId}}
  }
  try{
    if(id.startsWith('E')){
      const [blockId,part,field]=c.allow.split('.')
      const expected=structuredClone(doc.deck)
      const slide=expected.slides.find(p=>p.blocks.some(b=>b.blockId===blockId))!
      const block=slide.blocks.find(b=>b.blockId===blockId)!
      const itemId=field?part:undefined
      const owner=itemId&&block.type==='card-grid'?block.items.find(i=>i.itemId===itemId)!:block
      Object.assign(owner,{[field??part!]:c.value})
      const target={slideId:slide.slideId,blockId,itemId}
      const literal:Record<string,string>={E01:'改成三列',E02:'改成两列',E08:'加粗'}
      const intent=literal[id]||field==='title'?{kind:'instruction',text:literal[id]??'给选中卡片的标题加上检索前缀'}:
        {kind:'operations',ops:[{op:'setText',blockId,itemId,field:field??part,text:c.value}]}
      const {d,confirm}=await draft({...base,requestId:id,target,intent})
      assert.equal(d.changes.length,1)
      assert.deepEqual(d.candidate.deck,expected)
      assert.deepEqual(calls,field==='title'?['edit']:[])
      const saved=s.confirm(confirm)
      assert.equal(saved.revision,13)
      assert.deepEqual(s.read().deck,expected)
      if(id==='E08'){
        const {pptx}=await exportDeck(saved,{outputRoot:dir})
        const zip=await JSZip.loadAsync(readFileSync(pptx))
        const xml=await zip.file('ppt/slides/slide2.xml')!.async('string')
        const runs=xml.match(/<a:r>[\s\S]*?<\/a:r>/g)??[]
        for(const text of ['100次','92%','50毫秒']){
          assert.ok(runs.some(r=>r.includes('<a:t>'+text+'</a:t>')&&/\bb="1"/.test(r)))
        }
      }
    }else if(id==='A01'){
      const map=s.preview()!.map
      const boxes=map.pages[1]!.elements.filter(e=>e.itemId==='item-0'||e.itemId==='item-1').map(e=>e.bbox)
      const x=Math.min(...boxes.map(b=>b.x)),y=Math.min(...boxes.map(b=>b.y))
      const r=Math.max(...boxes.map(b=>b.x+b.w)),d=Math.max(...boxes.map(b=>b.y+b.h))
      const hit=select(map,'s2',[{x,y},{x:r,y},{x:r,y:d},{x,y:d}])
      assert.equal(hit.selectedBlockId,undefined)
      assert.deepEqual(hit.candidates.map(v=>v.itemId).sort(),['item-0','item-1'])
      assert.deepEqual(s.read(),doc)
      return
    }else if(id==='A03'||id==='A04'){
      await assert.rejects(s.run({...base,requestId:id,target:{...group,itemId:'item-1'},
        intent:{kind:'instruction',text:id==='A03'?'改成三列':'给选中卡片的标题加上检索前缀'}}),
        {code:id==='A03'?'NEEDS_CLARIFICATION':'INVALID_OUTPUT'})
      assert.deepEqual(s.read(),doc)
    }else{
      const {confirm}=await draft({...columns,requestId:id})
      const first=id==='V01'?await draft({...columns,requestId:'other'}):undefined
      if(id==='V03'){
        s.cancel(id)
        assert.throws(()=>s.confirm(confirm),{code:'INVALID_DRAFT'})
        assert.deepEqual(s.read(),doc)
      }else{
        if(id==='V02'){s.close();s=open()}
        const saved=s.confirm(first?.confirm??confirm)
        const expected=structuredClone(doc.deck)
        Object.assign(expected.slides[1]!.blocks[1]!,{columns:3})
        assert.deepEqual(saved.deck,expected)
        assert.equal(saved.revision,13)
        if(id==='V01')assert.throws(()=>s.confirm(confirm),{code:'REVISION_CONFLICT'})
        if(id==='V02')assert.deepEqual(s.confirm(confirm),saved)
        if(id==='V04'){
          const d=await s.run({...base,mode:'restore',baseRevision:13,targetRevision:12,requestId:'restore'})
          assert.ok('draftId' in d)
          s.confirm({requestId:'restore',baseRevision:13,renderId:d.renderId,draftId:d.draftId})
          assert.equal(s.read().revision,14)
          assert.deepEqual(s.read().deck,doc.deck)
          assert.deepEqual(s.read(13),saved)
        }else assert.deepEqual(s.read(),saved)
      }
    }
    assert.equal(s.status(id).events.at(-1)?.state,c.terminal)
  }finally{s.close();rmSync(dir,{recursive:true,force:true})}
}

let passed=0,failed=0,unrun=0
for(const c of cases){
  if(!/^(E(0[1-9]|1[01])|A0[134]|V0[1-4])$/.test(c.id)){
    console.log(c.id,'NOT_RUN',c.input)
    unrun++
    continue
  }
  const start=performance.now()
  try{
    await trial(c)
    console.log(c.id,'PASS',Math.round(performance.now()-start),'ms')
    passed++
  }catch(e){
    failed++
    console.error(c.id,'FAIL',e instanceof Error?e.message.slice(0,240):'unknown')
  }
}
console.log({mode:'offline',passed,failed,unrun})
if(failed)process.exitCode=1
