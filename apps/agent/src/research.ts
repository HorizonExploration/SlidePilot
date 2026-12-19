import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { requireValid, type Source } from './protocol.ts'

const clean = (s:string) => s.replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu,' ').trim()
const work = z.object({
  id: z.string().regex(/^https:\/\/openalex\.org\/W\d+$/),
  title: z.string(), doi: z.string().nullable().optional(),
  abstract_inverted_index: z.record(z.string(),z.array(z.int().min(0).max(50000)))
})
const entry = z.object({
  id:z.string().regex(/^https?:\/\/arxiv\.org\/abs\/[\w.\/-]+$/),
  title:z.string(), summary:z.string()
})

function paper(title:string, body:string, url:string): Source[] {
  title = clean(title)
  body = clean(body)
  if (!title || body.length < 80) return []
  const key = createHash('sha256').update(title.toLowerCase()).digest('hex').slice(0,12)
  return [{sourceId:'paper-'+key, title:title.slice(0,120), url,
    text:(title+'\n'+body).slice(0,6000), timestamp:new Date().toISOString()}]
}

async function read(url:URL, request:typeof fetch) {
  const response = await request(url, {redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{'User-Agent':'SlidePilot/0.1 (https://github.com/HorizonExploration/SlidePilot)'}})
  requireValid(response.ok && response.body,'SEARCH','检索服务未返回正文')
  const reader = response.body.getReader()
  const chunks:Uint8Array[] = []
  let size=0
  try {
    for (;;) {
      const {done,value}=await reader.read()
      if (done) return Buffer.concat(chunks).toString('utf8')
      size+=value.length
      requireValid(size<=2_000_000,'SEARCH','检索结果过长')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
}

async function openAlex(query:string, request:typeof fetch) {
  const url = new URL('https://api.openalex.org/works')
  url.search = new URLSearchParams({search:query,per_page:'8',select:'id,doi,title,abstract_inverted_index'}).toString()
  const json=JSON.parse(await read(url,request))
  const results=z.array(z.unknown()).parse(json.results)
  return results.flatMap(item=>{
    const result=work.safeParse(item)
    if(!result.success) return []
    const {title,id,doi,abstract_inverted_index}=result.data
    const words:string[]=[]
    for(const [token,positions] of Object.entries(abstract_inverted_index)){
      for(const i of positions) words[i]=token
    }
    return paper(title,words.join(' '),doi && /^https:\/\/doi\.org\/10\.\d+\/[^\s<>]+$/.test(doi) && doi.length<=1024 ? doi : id)
  }).slice(0,5)
}

async function arxiv(query:string, request:typeof fetch) {
  const url=new URL('https://export.arxiv.org/api/query')
  const terms=query.match(/[\p{L}\p{N}.-]+/gu)??[]
  url.search=new URLSearchParams({search_query:terms.map(t=>'all:'+t).join(' AND '),max_results:'4'}).toString()
  const xml=await read(url,request)
  requireValid(!/<!DOCTYPE|<!ENTITY/i.test(xml),'SEARCH','不支持的 XML 声明')
  const feed=new XMLParser({parseTagValue:false}).parse(xml).feed
  return [feed?.entry].flat().flatMap(item=>{
    const result=entry.safeParse(item)
    if(!result.success) return []
    const {title,summary,id}=result.data
    return paper(title,summary,id.replace(/^http:/,'https:'))
  })
}

// Only the query crosses this boundary. Result links are for readers, never fetched.
export async function searchPapers(query:string, request:typeof fetch=fetch):Promise<Source[]> {
  requireValid(query.trim() && query.length<=120,'SEARCH','请使用 1 至 120 字的公开检索词')
  const results=await Promise.allSettled([openAlex(query,request),arxiv(query,request)])
  const sources=new Map<string,Source>()
  for(const r of results) if(r.status==='fulfilled') {
    for(const s of r.value) if(!sources.has(s.sourceId)) sources.set(s.sourceId,s)
  }
  requireValid(sources.size,'SEARCH', (results.every(r=>r.status==='rejected')?'论文检索服务不可用':'没有找到带摘要的论文')+
    '。请用 /search 英文关键词 重试，或 /load 载入资料后重新输入需求。')
  return [...sources.values()]
}
