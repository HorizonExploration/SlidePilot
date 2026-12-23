import {mkdir,writeFile} from 'node:fs/promises'
import {z} from 'zod'
import {documentSchema,layoutSchema,taskSchema,draftSchema,selectionSchema,eventSchema,confirmSchema,reviewSchema} from './src/index.ts'

const dir=new URL('./schemas/',import.meta.url)
await mkdir(dir,{recursive:true})
for(const [name,schema] of Object.entries({
  document:documentSchema,layout:layoutSchema,task:taskSchema,draft:draftSchema,selection:selectionSchema,event:eventSchema,confirm:confirmSchema,
  review:reviewSchema
})){
  const json=z.toJSONSchema(schema,{reused:'ref'})
  await writeFile(new URL(name+'.v1.schema.json',dir),JSON.stringify(json,null,2)+'\n')
}
