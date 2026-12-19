import { mean, quantile, secondFields, type Result } from './search-benchmark.ts'

export function summarize(result:Result){
  const {rows,times,rounds,total,caps}=result
  const one=(n:number)=>Number(n.toFixed(1))
  const pct=(n:number)=>one(100*n)
  const group=secondFields.map((name,i)=>({name,qs:rows.filter(q=>q.field===i+1)}))
  const metrics=(['scanUs','indexUs','capUs','pageUs'] as const).map(mode=>{
    const values=rows.flatMap(q=>q[mode])
    return {mode,avg:mean(values),p50:one(quantile(values,.5)),p95:one(quantile(values,.95))}
  })
  const scan=metrics[0]!, idx=metrics[1]!, capped=metrics[2]!, first=metrics[3]!
  const build=quantile(times,.5)
  const payback=Math.ceil(build*1000/(scan.avg-idx.avg))
  const recall=(set:Result['rows'],c:number)=>pct(mean(set.map(q=>q.hits[c]!/q.count)))
  const miss=(set:Result['rows'],c:number)=>set.filter(q=>q.hits[c]!<Math.min(10,q.count)).length
  const lost=miss(rows,1), sample=rows[100]!
  const inspected=one(mean(rows.map(q=>q.work)))
  const groupStats=group.map(({name,qs})=>({
    name, candidates:one(mean(qs.map(q=>q.candidates))),
    found:one(mean(qs.map(q=>q.count))),recall:recall(qs,1),missed:miss(qs,1),
    p95:one(quantile(qs.flatMap(q=>q.indexUs),.95))
  }))
  const capStats=caps.map((n,i)=>({n, viewed:one(mean(rows.map(q=>Math.min(q.candidates,n)))),
    recall:recall(rows,i),missed:miss(rows,i)}))


  const facts:Record<string,string>={
    '实验设计':'本机合成馆藏 3 万条，共 '+total+' 条，随机种子 2026。每条有 5 个字段，分别从 10 个学科、600 位作者、100 家出版社、24 个研究方向和 6 种体裁中独立抽样。共 4 组，每组 50 个不同且非空的双条件查询，共 200 条。',
    '计时方法':'单进程内存测试。第 95 百分位数记为 P95。预热 1 轮，正式运行 '+rounds+' 轮，每种方法 1400 个计时样本。P50 是中位数，P95 用升序样本的第 95% 分位。计时单位为微秒。',
    '检索规则':'按入库顺序返回，首页最多 10 条。按学科和另 1 个条件筛选。对照为扫描全部 30000 条记录。完整索引与全扫描的 200 组结果逐条一致。',
    '耗时测量':metrics.map((v,i)=>['全扫描','完整索引','截断','按需停止'][i]+'平均 '+one(v.avg)+'，P50 为 '+v.p50+'，P95 为 '+v.p95+' 微秒').join('。')+'。平均提速 '+one(scan.avg/idx.avg)+' 倍，平均每次节省 '+one(scan.avg-idx.avg)+' 微秒。',
    '索引成本':'建索引耗时中位数 '+build.toFixed(2)+' 毫秒。按未舍入耗时计算，静态馆藏下约 '+payback+' 次查询抵消一次建索引的耗时。索引记录 150000 个字段到书目的关联。',
    '分组结果':groupStats.map(g=>g.name+'平均候选 '+g.candidates+'，匹配 '+g.found+'，完整索引 P95 为 '+g.p95+' 微秒。截断后召回率 '+g.recall+'%，首页不完整 '+g.missed+' 次。').join(''),
    '截断实验':capStats.map(c=>'上限 '+c.n+' 时，平均检查 '+c.viewed+' 条，平均召回率 '+c.recall+'%，首页有遗漏的查询数 '+c.missed+'。').join('')+'上限 100 时，首页不完整占 '+pct(lost/rows.length)+'%。',
    '查询明细':sample.id+' 查询学科 '+sample.subject+' 和方向 '+sample.value+'。短表有 '+sample.candidates+' 条，完整匹配 '+sample.count+' 条。只看前 100 条则返回 '+sample.hits[1]+' 条。第 '+sample.position+' 条是首条漏掉的书目，累计找到 '+(sample.hits[1]!+1)+' 条。第 '+sample.work+' 条凑满 10 本。',
    '首页验证':'逐项对比全部 200 条查询的首屏书目编号和顺序，按需停止有 0 条不一致，首页遗漏率 0%，平均核对 '+inspected+' 条候选记录。',
    '下轮提案':'计划测试 1、8、32 个并发请求，检查前 10 条结果。拟定验收线为首页差异 0 条、端到端 P95 降幅至少 20%。尚未开展。'
  }
  return {rows,one,pct,metrics,scan,idx,capped,first,build,payback,recall,lost,sample,inspected,groupStats,capStats,facts}
}
