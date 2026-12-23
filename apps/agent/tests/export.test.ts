import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import JSZip from 'jszip'
import { ProjectSession,loadDocument,toDeck,chooseTheme, exportDeck, SlideAgent, typstRenderer, visualReviewer, type Deck } from '../src/index.ts'
import { typeset } from '../src/typst.ts'
import { validatePptx } from '../src/pptx.ts'

const sample:Deck=JSON.parse(await readFile(new URL('../examples/report.json',import.meta.url),'utf8'))
const example=JSON.parse(await readFile(new URL('../examples/edit.json',import.meta.url),'utf8'))
const root=await mkdtemp(join(tmpdir(),'slidepilot-test-'))
test.after(async()=>{await rm(root,{recursive:true,force:true})})

test('select a theme by purpose or override',()=>{
  assert.equal(chooseTheme('auto','毕业答辩'),'defense')
  assert.equal(chooseTheme('auto','产品演示'),'technology')
  assert.equal(chooseTheme('minimal','项目展示'),'minimal')
  assert.throws(()=>chooseTheme('bogus'),{code:'THEME'})
})

test('successive exports validate native objects, workbook, PDF, previews and source spans',async()=>{
  const seen:string[]=[]
  for(const theme of ['technology','academic','minimal','defense'] as const){
    const {dir,review,pptx,pdf}=await exportDeck(sample,{theme,outputRoot:root})
    assert.ok(!seen.includes(dir))
    seen.push(dir)
    const zip=await JSZip.loadAsync(await readFile(pptx))
    assert.equal(review.objects.charts,1)
    assert.equal(review.objects.tables,1)
    assert.match(await zip.file('ppt/slides/slide3.xml')!.async('string'),/<a:tbl>/)
    assert.match(await zip.file('ppt/slides/slide4.xml')!.async('string'),/<a:buChar/)
    assert.equal((await readFile(pdf)).subarray(0,5).toString(),'%PDF-')
    for(const n of [1,2,3,4]) {
      const png=await readFile(join(dir,'previews/slide-0'+n+'.png'))
      assert.equal(png.readUInt32BE(16),1280)
      assert.equal(png.readUInt32BE(20),720)
      assert.ok(png.length>6000)
    }
    const map=JSON.parse(await readFile(join(dir,'layout-map.json'),'utf8'))
    const source=(await readFile(join(dir,'slides.typ'),'utf8')).split('\n')
    for (const {source:span} of map.blocks) {
      assert.match(source[span.startLine-1]!,/^#element/)
      assert.ok(span.endLine>=span.startLine && span.endLine<=source.length)
    }
    assert.deepEqual(JSON.parse(await readFile(join(dir,'slides.json'),'utf8')),sample)
    if(theme==='academic'){
      zip.remove('ppt/slides/slide2.xml')
      await assert.rejects(validatePptx(await zip.generateAsync({type:'nodebuffer'}),typeset(sample,theme).pages),{code:'EXPORT'})
    }
  }
})
test('Typst treats user markup as text and measures overflow',()=>{
  const deck=structuredClone(sample)
  deck.slides[0]!.title='#panic("fail") <demo> & [title]'
  const block=deck.slides[1]!.blocks[1]!
  if(block.type!=='text') throw Error()
  block.body='很长的内容'.repeat(31)
  const doc=typeset(deck,'technology')
  assert.ok(doc.pages[1]!.repairs.length)
  block.body='很长的内容'.repeat(350)
  assert.throws(()=>typeset(deck,'technology'),{code:'OVERFLOW'})
})
test('editable card-group can be rerendered after local edit',async()=>{
  const agent=new SlideAgent({renderer:typstRenderer('academic')})
  agent.open(example.project)
  const draft=await agent.run(example.request)
  assert.equal(draft.checks,'rendered')
  const {review}=await exportDeck(draft.deck,{outputRoot:root})
  assert.equal(review.objects.tables,1)
  assert.equal(draft.changes[0]?.after,3)
})

test('image, line chart, and optional visual reviewer',async()=>{
  const deck=structuredClone(sample)
  const chart=deck.slides[1]!.blocks[0]!
  if(chart.type!=='chart') throw Error()
  chart.kind='line'
  const png=typeset(sample,'minimal').previews().next().value!
  deck.slides[3]!.blocks=[{type:'image',data:'data:image/png;base64,'+png.toString('base64'),alt:'截图',blockId:'img',emphasis:false}]
  let n=0
  const {review,dir}=await exportDeck(deck,{outputRoot:root,visualReview:visualReviewer({
    locality:'local',async complete(call){assert.ok(call.png);n++;return {issues:[]}}
  })})
  const bundle=await loadDocument(join(dir,'document.json'))
  assert.deepEqual(toDeck(bundle.document,bundle.blobs),deck)
  const database=join(root,'assets.sqlite')
  new ProjectSession(bundle.document,{database,blobs:bundle.blobs}).close()
  const reopened=new ProjectSession(bundle.document,{database})
  assert.deepEqual(toDeck(reopened.read(),reopened.resources()),deck)
  reopened.close()
  assert.equal(review.objects.images,1)
  assert.equal(n,4)
  assert.deepEqual(review.visualReview,[])
})
