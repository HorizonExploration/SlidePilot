import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { summarize } from './meeting-data.ts'
import { benchmark, type Result } from './search-benchmark.ts'
import { exportDeck, type Deck, type Block } from '../src/index.ts'

// Reuse measured observations by default so the published slide numbers are reproducible.
const result:Result = process.argv.includes('--rerun') ? benchmark()
  : JSON.parse(await readFile(new URL('meeting-run.json',import.meta.url),'utf8'))
const {rows,one,pct,metrics,scan,idx,capped,first,build,payback,recall,lost,sample,inspected,groupStats,capStats,facts}=summarize(result)
const deck:Deck={sources:[],slides:[]}
const refId=(name:string)=>'ref-'+(Object.keys(facts).indexOf(name)+1)
for(const [name,text] of Object.entries(facts)) deck.sources.push({sourceId:refId(name),text:name+'。'+text})
type Payload<T> = T extends Block ? Omit<T,'blockId'|'emphasis'> : never
type Item = Payload<Block>
function page(title:string,refs:string[],notes:string,...items:Item[]){
  const slideId='s'+(deck.slides.length+1)
  const blocks=items.map((item,i)=>({...item,blockId:slideId+'-b'+(i+1),emphasis:false}))
  deck.slides.push({slideId,title,sourceIds:refs.map(refId),notes,blocks})
}
const text=(body:string):Item=>({type:'text',body})
const list=(...items:string[]):Item=>({type:'list',items})
const table=(headers:string[],data:(string|number)[][]):Item=>({type:'table',headers,rows:data.map(row=>row.map(String))})
const chart=(metric:string,unit:string,labels:string[],values:number[]):Item=>({type:'chart',kind:'bar',metric,unit,labels,values})
const pairs=(...data:[string,string][]):Item=>({type:'card-grid',columns:1,items:data.map(([title,body])=>({title,body}))})

page('校园图书检索如何提速？',['实验设计','检索规则'],
  '本周我们把检索分成两个任务。书目导出要找齐所有结果，读者打开列表时只需要首页。今天想请大家判断，这两个入口能否共用一个停止条件。所有书目均为合成记录，耗时来自本机实际运行。',
  {type:'slide-cover',subtitle:'检索系统组会 · 3 万条模拟书目的本机测试'})

page('检查了 100 条候选，为什么只找到 7 本书？',['查询明细','检索规则'],
  '先看一条真实运行过的合成查询。每条候选已满足一个筛选条件，仍要核对另一个条件。数据库里其实有足够的书填满首页。这个反例说明，读者看到的结果数量取决于程序什么时候停止。',
  pairs(['读者的请求','按学科和研究方向筛选，先看最早入库的 10 本书。'],
        ['完整结果','符合两个条件的共有 127 本，足够填满首页。'],
        ['问题所在','前 100 条候选中，只有 7 本同时满足两个条件。']))

page('两种检索任务需要不同的验收标准',['检索规则'],
  '把按入库顺序全扫描的结果作为参照。导出任务要核对整份编号序列。首页任务只核对前十个编号。如果实际只有四本，两种任务都必须完整返回这四本。此处不评估相关性排序。',
  table(['使用场景','用户需要的结果','通过条件'],[
    ['导出书目','全部匹配记录','书目编号和顺序全都一致'],
    ['浏览首页','最先匹配的 10 本','与完整结果的前 10 本一致'],
    ['匹配不足 10 本','所有符合条件的书','不遗漏，也不补入无关结果']]),
  text('本轮统一按入库顺序返回，暂不比较相关性排名。'))

page('用 200 条查询覆盖四种筛选方式',['实验设计','分组结果'],
  '固定种子生成三万条书目，再随机打乱。每个字段组合按遇到的先后选取五十个不重复的查询。所有查询至少命中一本书。合成数据的字段相互独立，四类等权，与真实读者的使用频率可能不同。',
  table(['学科搭配的字段','可选值数量','查询数','平均匹配书目数'],groupStats.map((g,i)=>[g.name,[600,100,24,6][i]!,50,g.found])),
  text('每组抽取 50 个不同的查询条件组合，每个组合都能找到至少一本书。'))

page('倒排索引怎样减少检查量？',['查询明细','检索规则'],
  '每个字段值都对应一张按入库顺序排列的书目编号表。任何同时满足两个条件的记录都在两张表中，所以从短表开始不会排除正确结果。只要读完整张短表，顺序就和全扫描保持一致。',
  pairs(['建立索引','每个字段值对应一份按入库顺序排列的书目编号表。'],
    ['选择短表','Q101 查询学科 6 和方向 20。方向表较短，共 1281 条。'],
    ['核对条件','核对学科后留下 127 本，省去了对其余书目的扫描。']))

page('怎样让四种策略的耗时可比？',['计时方法','检索规则','截断实验'],
  '实验环境为 '+result.platform+' / '+result.arch+'，使用 Node.js '+result.node+'。在同一进程中先预热一轮。每轮打乱查询顺序，每条查询随机轮换各方法的起始顺序。计时覆盖候选选择、条件检查和结果编号写入，不含建索引、磁盘、网络和浏览器渲染。微秒级差异容易受运行时抖动影响。',
  list('全扫描、完整索引、只查前 100 条和凑满 10 本即停，使用同一批查询。',
       '预热 1 轮后再测 7 轮。打乱查询顺序，每种方法记录 1400 次耗时。',
       '按耗时排序，用第 95 百分位数（P95）观察较慢的查询。',
       '只计内存检索时间，另行校验结果。建索引、网络和页面渲染单独考虑。'))

page('使用索引后，检索速度约为全扫描的 '+one(scan.avg/idx.avg)+' 倍',['检索规则','耗时测量'],
  '只比较完整检索。对每条查询，我们先断言两个方法返回的编号序列完全相等，再计算耗时。提速倍数使用全扫描平均耗时除以索引平均耗时。这里只能说明内存中的筛选环节，不代表网页打开速度。',
  chart('返回全部匹配书目的平均耗时','微秒',['全扫描','完整索引'],[one(scan.avg),one(idx.avg)]),
  text('200 条查询的结果与顺序全部一致。平均每次少用 '+one(scan.avg-idx.avg)+' 微秒。'))

page('按体裁筛选时，索引仍要检查大量候选',['分组结果','计时方法'],
  '把每组五十条查询的七轮耗时合在一起，按升序取第 95 百分位。按作者筛选往往只需查几十条记录，而体裁列表通常有数千条。候选长度和匹配结果数量一起变化，尚不能把耗时差异全部归因于短表长度。',
  chart('各类查询的索引检索 P95 耗时','微秒',groupStats.map(g=>g.name),groupStats.map(g=>g.p95)),
  text('按作者筛选平均检查 '+groupStats[0]!.candidates+' 条候选，按体裁筛选要检查 '+groupStats[3]!.candidates+' 条。'))

page('约 '+payback+' 次查询可抵消一次建索引的耗时',['索引成本','耗时测量','计时方法'],
  '每条记录包含五个索引字段，因此要维护十五万个字段值和记录编号之间的关联。用七次建索引的耗时中位数，除以每次查询节省时间的均值，向上取整。计算使用原始计时值，表中只显示舍入后的结果。若频繁更新馆藏，还要加上维护成本。',
  table(['成本项','测量或估算结果'],[
    ['单次建索引耗时中位数',build.toFixed(2)+' 毫秒'],
    ['每次查询平均节省',one(scan.avg-idx.avg)+' 微秒'],
    ['抵消一次建索引成本',payback+' 次查询']]),
  text('估算假设馆藏保持不变，暂未计入索引占用的内存和更新成本。'))

page('只查前 100 条候选，哪些结果会丢失？',['分组结果','截断实验'],
  '对每条查询，用找回的书目数除以完整匹配数，再对组内查询等权平均。按作者筛选时，候选列表通常不到一百条。按体裁筛选时，一百条只覆盖短表开头的一小段。这里评估的是全量召回，下一页再看首页。',
  chart('每组查询的平均召回率','%',groupStats.map(g=>g.name),groupStats.map(g=>g.recall)),
  text('每条查询等权计算，平均召回率为 '+recall(rows,1)+'%。按体裁筛选时漏得最多。'))

page('把候选上限调到 300 条就够了吗？',['截断实验','检索规则'],
  '第二列是实际核对的候选条数，不足上限的列表会提前读完。最后一列比较首页所需的书目，完整结果不足十本时以实际数量为准。三百条在这批样本上碰巧够用，对新查询没有保证。即使首屏正确，导出的全量结果仍然可能缺失。',
  table(['候选上限','平均检查条数','平均召回率','首页有遗漏的查询数'],
    capStats.map(c=>[c.n,c.viewed,c.recall+'%',c.missed])),
  text('上限为 300 条时，样本中的首页都完整，但平均召回率仅为 '+capStats[2]!.recall+'%。'))

page('找到第 10 本符合条件的书再停',['查询明细','检索规则'],
  '回到开场的查询。第 139 条候选是第一本被固定上限漏掉的书。继续读到第 157 条时刚好找到第十本。若读者要求导出，仍需处理余下的候选。下一页可以从已检查位置继续，但本轮尚未测翻页。',
  table(['查询 Q101','已检查候选数','已找到的书目数'],[
    ['固定上限停止',100,sample.hits[1]!],
    ['找到第 8 本',sample.position!,sample.hits[1]!+1],
    ['首页凑满后停止',sample.work,10],
    ['读完整张短表',sample.candidates,sample.count]]),
  text('这条查询只需检查 '+sample.work+' 条候选就能给出正确首页，无需查完 '+sample.candidates+' 条。'))

page('找到 10 本再停，200 次查询的首页均与全扫描一致',['首页验证','截断实验','耗时测量','检索规则'],
  '比较两种提前停止的方法时，都只取最先入库的十本书。按命中数停止遇到稀少匹配时可能读完整张短表。两种方法的微秒级耗时差距很小，推荐依据是能否保住首页结果，而非这点计时差异。',
  table(['首页策略','平均核对条数','P95 耗时（微秒）','首页有遗漏的查询数'],[
    ['只查前 100 条',capStats[1]!.viewed,capped.p95,lost],
    ['凑满 10 本即停',inspected,first.p95,0]]),
  text('固定上限导致 '+pct(lost/rows.length)+'% 的查询漏掉首页结果。按命中数停止解决了这些遗漏。'))

page('如果改按相关性排序，还能提前停止吗？',['检索规则','首页验证'],
  '这是本轮最重要的适用边界。如果按相似度打分，晚出现的一本书可能更相关。此时即使前十本都有命中，也不能认定它们就是相关性最高的十本。需要另行设计带评分上界的停止条件，并与完整评分排序比较。',
  pairs(['本轮成立的条件','候选列表和首页都按入库顺序排列，后续记录不影响首页。'],
    ['可能失败的场景','按相关性排序时，后找到的书可能得分更高。'],
    ['需要补测的查询','零命中查询、热门查询和索引更新期间的连续翻页。']))

page('下一轮先验证首页，再决定是否试用',['下轮提案','检索规则'],
  '请组内确认两件事。第一，实际产品是否有按入库顺序展示的入口。第二，是否认可下面的试验门槛。若产品只按相关性排序，下一轮优先做完整评分对照。并发与端到端结果都还没有测量。',
  list('导出时查完短表。按入库顺序浏览时，首页凑满 10 本就停。',
       '用脱敏查询测试 1、8、32 个并发请求，补测零命中和热门条件。',
       '与查完短表相比，目标是首页差异 0 条，端到端 P95 降低至少 20%。',
       '请组内确认首页排序规则和试用门槛，再安排下一轮测试。'))

const output=await exportDeck(deck,{theme:'minimal'})
const notes=deck.slides.map((s,i)=>'## 第 '+(i+1)+' 页　'+s.title+'\n\n'+s.notes).join('\n\n')
await Promise.all([
  writeFile(join(output.dir,'speaker-notes.md'),'# 检索系统组会讲稿\n\n'+notes+'\n'),
  writeFile(join(output.dir,'measurements.json'),JSON.stringify(result,null,2)),
  writeFile(join(output.dir,'summary.json'),JSON.stringify({metrics,groupStats,capStats,inspected,payback},null,2))
])
console.log(output.pptx)
console.log(output.pdf)
console.log(output.review)
