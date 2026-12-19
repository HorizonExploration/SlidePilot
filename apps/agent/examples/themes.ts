import { readFile } from 'node:fs/promises'
import { exportDeck, type Theme, type Block, type Deck } from '../src/index.ts'
import { summarize } from './meeting-data.ts'
import type { Result } from './search-benchmark.ts'

const result:Result=JSON.parse(await readFile(new URL('meeting-run.json',import.meta.url),'utf8'))
const {one,pct,scan,idx,first,capped,capStats,groupStats,inspected,lost,sample,facts,rows}=summarize(result)
type Payload<T>=T extends Block?Omit<T,'emphasis'|'blockId'>:never
type Item=Payload<Block>
const text=(body:string):Item=>({type:'text',body})
const table=(headers:string[],rows:(string|number)[][]):Item=>({type:'table',headers,rows:rows.map(row=>row.map(String))})
const chart=(metric:string,unit:string,labels:string[],values:number[]):Item=>({type:'chart',kind:'bar',metric,unit,labels,values})
const metrics=(...items:[string,string][]):Item=>({type:'metrics',items:items.map(([value,label])=>({label,value}))})
const steps=(...pairs:[string,string][])=>pairs.map(([title,body])=>({title,body}))
const list=(...items:string[]):Item=>({type:'list',items})
const comparison=(left:string,right:string):Item=>({type:'slide-two-col',left,right})
const sources=Object.entries(facts).map(([name,text],i)=>({sourceId:'lab-'+(i+1),title:name,text:name+'。'+text}))

export function example(theme:Theme){
  const deck:Deck={slides:[],sources}
  const tech=theme==='technology',minimal=theme==='minimal',defense=theme==='defense'
  let chapter=tech?'使用场景':minimal?'问题':'研究背景'
  function page(title:string,refs:number[],notes:string,...blocks:Item[]){
    const slideId='s'+(deck.slides.length+1)
    deck.slides.push({slideId,title,notes,...(deck.slides.length?{chapter}:{}),sourceIds:refs.map(i=>'lab-'+i),
      blocks:blocks.map((b,i)=>({...b,blockId:slideId+'-b'+i,emphasis:false}))})
  }
  const titles={
    academic:['双条件书目检索的提前停止策略','基于 3 万条模拟书目的对照实验'],
    technology:['校园图书检索提速','3 万条模拟书目的本机测试，比较首页浏览和全量导出'],
    minimal:['首页为什么少了三本书？','检索组会　/　一次双条件查询的排查记录'],
    defense:['基于倒排索引的书目检索优化研究','双条件查询中的响应时间与结果完整性']
  }
  const [title,subtitle]=titles[theme]!
  page(title!,[1,3],'同一份合成馆藏，分别考察全量导出和首页浏览。所有时间均为本机内存测试。',{type:'slide-cover',subtitle:subtitle!})
  if(defense) page('研究内容概览',[1,3,9],'研究从一条缺书的查询开始，再讨论如何验证停止条件。',list(
    '研究背景与首页遗漏问题','候选选择与检索停止条件','对照实验与结果分析','适用范围与后续工作'))
  page(minimal?'查到第 100 条就停，会漏掉什么？':tech?'匹配 127 本书，首页为什么只显示 7 本？':'固定候选上限会使首页缺少书目',[3,8],
    '查询 Q101 同时限定学科与研究方向。入库顺序决定了首先应该展示的十本书。候选条数只说明检查了多少记录。',
    metrics([String(sample.count)+' 本','全部匹配'],['10 本','首页应显示'],[String(sample.hits[1])+' 本','只查前 100 条时显示']),
    text('第 8 本匹配书目排在候选列表的第 '+sample.position+' 位。'))
  if(!defense) page(tech?'浏览首页和导出书目需要不同的停止条件':minimal?'读者要的是哪一组结果？':'同一查询有两种完整性要求',[3],
    '两种任务都以全扫描的结果为参照。少于十本时，首页应返回全部匹配书目。',
    comparison('浏览首页时，按入库顺序返回前 10 本匹配书目。','导出书目时，要找齐所有匹配项，并保留原来的顺序。'))
  chapter=tech?'系统设计':minimal?'检索过程':'研究方法'
  page(tech?'索引缩小查找范围，结果层决定何时停止':minimal?'从哪里开始找书？':'倒排索引缩小双条件检索的候选范围',[1,3,8],
    '每条记录对应多个字段，每个字段值映射到一张按入库顺序排列的编号表。任何同时匹配的记录必然出现在较短的一张表中。',
    {type:'architecture',layers:steps(['查询入口','接收学科与作者、出版社、研究方向或体裁的组合条件。'],
      ['倒排索引','按字段值查找两张有序的书目编号表，选择较短的一张。'],
      ['条件核对','顺序读取候选书目，检查它是否满足另一个条件。'],
      ['结果输出','首页凑满 10 本即可返回，导出时继续读完候选表。'])})
  page(tech?'按命中数停止，读者就能看到完整首页':minimal?'第 10 本书藏在哪里？':'命中数决定首页检索的停止位置',[8,3],
    '对于 Q101，扫描一百条候选后仍缺三本。按入库顺序读到第一百五十七条即可凑齐，剩余记录不影响首页。',
    {type:'flow',steps:steps(['检查 100 条','仅有 '+sample.hits[1]+' 本符合条件。'],
      ['检查 '+sample.position+' 条','找到第 8 本匹配书目。'],['检查 '+sample.work+' 条','找到第 10 本，返回首页。'])})
  if(minimal) page('停止条件应该写在哪里？',[3,8],'这里是按入库顺序检索的伪代码。只有核对过第二个条件后，才能给命中数加一。',
    {type:'code',snippet:'for book in candidates:\n    if matches(book):\n        results.append(book)\n    if len(results) == 10:\n        break',explanation:'检查命中数。候选表读完仍不足 10 本时，返回已有结果。'})
  chapter=tech?'实测效果':minimal?'实验结果':'实验验证'
  if(!tech) page(minimal?'时间到底测到了哪一步？':'同一组查询用于比较四种检索策略',[1,2,3,7],
    '比较全扫描、完整索引、固定上限和按命中数停止。每轮打乱查询顺序，计时仅覆盖内存中选择候选、核对条件和写入结果编号。',
    table(['实验项','设置'],[['数据集','3 万条合成书目，5 个字段'],['查询集','4 组双条件查询，每组 50 条'],
      ['重复测量','预热 1 轮，正式 7 轮'],['计时单位','微秒，每种方法 1400 个样本']]),
    text('本机测试只计内存检索耗时，不含建索引、传输和渲染。'))
  page(tech?'全量检索速度提高到原来的 '+one(scan.avg/idx.avg)+' 倍':minimal?'找齐所有书需要多久？':'完整索引将平均检索耗时降至 '+one(idx.avg)+' 微秒',[3,4],
    '只比较全量结果。先对照编号和顺序，再比较平均耗时。倍数根据未舍入的原始数据计算。',
    chart('单次全量检索平均耗时','微秒',['全扫描','完整索引'],[one(scan.avg),one(idx.avg)]),
    text('200 条查询返回的书目与顺序全部一致。每次查询平均节省 '+one(scan.avg-idx.avg)+' 微秒。'))
  page(minimal?'为什么按体裁筛选最慢？':'按体裁筛选时，检索耗时的第 95 百分位最高',[2,6],
    '每组五十条查询各测七轮，取耗时分布的第九十五百分位。候选数与匹配数同时变化，本轮无法单独估计各自的影响。',
    chart('索引检索 P95 耗时','微秒',groupStats.map(g=>g.name),groupStats.map(g=>g.p95)),
    text('按体裁筛选平均检查 '+groupStats[3]!.candidates+' 条候选，按作者筛选只需检查 '+groupStats[0]!.candidates+' 条。'))
  page(minimal?'把上限调到 300 条就够了吗？':'固定上限仍会遗漏需要导出的书目',[7,3],
    '召回率为找回的书目占完整匹配结果的比例，各查询等权平均。某一上限碰巧覆盖所有样本的首页，不能保证新查询同样完整。',
    table(['候选上限','平均召回率','首页遗漏次数'],capStats.map(c=>[c.n,c.recall+'%',c.missed])),
    text('上限为 300 条时，首页完整，平均召回率仅为 '+capStats[2]!.recall+'%。'))
  page(tech?'凑满 10 本再停，200 次查询的首页均通过核对':minimal?'以命中数为准，首页还会漏书吗？':'按命中数停止消除了样本中的首页遗漏',[3,4,7,9],
    '对比全扫描的首页书目编号和顺序。时间差很小，主要收益是保留首页完整性。匹配不足十条时仍需读完整张候选表。',
    table(['首页策略','平均检查量','P95（微秒）','遗漏次数'],[['只查前 100 条',capStats[1]!.viewed,capped.p95,lost],['凑满 10 本',inspected,first.p95,0]]),
    text('改为凑满 10 本再停后，首页遗漏率从 '+pct(lost/rows.length)+'% 降至 0%。'))
  chapter=tech?'试用计划':minimal?'讨论':'总结展望'
  page(minimal?'如果按相关性排序，还能提前停吗？':tech?'试用范围先限定在按入库顺序浏览的首页':'按命中数停止依赖候选顺序与展示顺序一致',[3,9,10],
    '下一轮要加入零命中和热门查询。目标值是拟议的验收条件，本次并未开展并发或端到端测试。',
    list('按入库顺序展示时，找到 10 本匹配书目即可返回首页。','按相关性排序时，后面的书可能得分更高，需另行验证。','下一轮用 1、8、32 个并发请求测试首页和端到端耗时。'))
  return deck
}

if(import.meta.main) for(const theme of ['academic','technology','minimal','defense'] as const){
  const result=await exportDeck(example(theme),{theme,outputRoot:'output/samples'})
  console.log(theme,result.pptx,result.review.objects.slides,result.review.design.warnings)
}
