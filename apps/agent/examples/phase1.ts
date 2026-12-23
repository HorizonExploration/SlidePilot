import {readFile,mkdir,writeFile,mkdtemp} from 'node:fs/promises'
import {join} from 'node:path'
import {ProjectSession,migrateDeck,select,exportDeck} from '../src/index.ts'

const {project,request}=JSON.parse(await readFile(new URL('./edit.json',import.meta.url),'utf8'))
const {document,blobs}=migrateDeck(project.deck,{projectId:project.projectId,revision:project.revision})
await mkdir('output',{recursive:true})
const dir=await mkdtemp('output/phase1-')
const session=new ProjectSession(document,{database:join(dir,'project.sqlite'),blobs,
  model:{locality:'local',async complete(){throw Error('离线示例禁用模型')}}})
try{
  const before=session.preview()!
  const hit=select(before.map,'s2',{x:587,y:112,w:317,h:347})
  if(hit.selectedBlockId!=='results')throw Error('目标不唯一')
  const task={schema:'slidepilot.task/1',mode:'edit',projectId:hit.projectId,requestId:request.requestId,
    baseRevision:hit.revision,origin:{client:'cli'},selection:{renderId:hit.renderId,method:hit.method},
    target:{slideId:hit.slideId,blockId:hit.selectedBlockId},intent:{kind:'instruction',text:request.instruction},
    constraints:{preserveText:true,preserveNumbers:true,preserveOtherBlocks:true}}
  const draft=await session.run(task)
  if(!('draftId' in draft))throw Error('缺少草稿')
  const {requestId,baseRevision,draftId,renderId}=draft
  const confirmed=session.confirm({requestId,baseRevision,draftId,renderId})
  const out=await exportDeck(confirmed,{blobs,outputRoot:dir})
  const restore=await session.run({schema:task.schema,projectId:task.projectId,requestId:'restore',origin:task.origin,
    mode:'restore',baseRevision:confirmed.revision,targetRevision:document.revision})
  if(!('draftId' in restore))throw Error('缺少恢复草稿')
  const restored=session.confirm({requestId:restore.requestId,baseRevision:restore.baseRevision,
    draftId:restore.draftId,renderId:restore.renderId})
  const files={document,layout:before.map,task,changes:draft.changes,events:session.status(requestId).events,restored}
  for(const [name,value] of Object.entries(files))await writeFile(join(dir,name+'.json'),JSON.stringify(value,null,2)+'\n')
  await writeFile(join(dir,'before.png'),Buffer.from(before.png[1]!,'base64'))
  await writeFile(join(dir,'after.png'),Buffer.from(draft.preview.png[1]!,'base64'))
  console.log(document.revision,'→',confirmed.revision,'→',restored.revision,out.pptx)
}finally{session.close()}
