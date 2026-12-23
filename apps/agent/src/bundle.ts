import {readFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {documentSchema,parse,requireValid,toDeck,type Blobs} from './protocol.ts'
import {reviewDocument} from './reviewer.ts'

export async function loadDocument(path:string){
  const document=parse(documentSchema,JSON.parse((await readFile(path,'utf8')).replace(/^\uFEFF/,'')))
  const blobs:Blobs=new Map()
  for(const a of document.deck.assets){
    const data=await readFile(join(dirname(path),'blobs',encodeURIComponent(a.blobId)+'.bin'))
    requireValid(data.length===a.sizeBytes,'INVALID_ASSET','文件长度不一致')
    blobs.set(a.blobId,'data:'+a.mimeType+';base64,'+data.toString('base64'))
  }
  reviewDocument(document,toDeck(document,blobs))
  return {document,blobs}
}
