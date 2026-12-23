import test from 'node:test'
import assert from 'node:assert/strict'
import ts from 'typescript'
import {readFileSync,readdirSync} from 'node:fs'
import {posix} from 'node:path'

function violations(file:string,source:string){
  const tree=ts.createSourceFile(file,source,ts.ScriptTarget.Latest,true)
  const hits:string[]=[]
  function visit(n:ts.Node){
    const spec=ts.isImportDeclaration(n)||ts.isExportDeclaration(n)?n.moduleSpecifier:
      ts.isCallExpression(n)&&(n.expression.kind===ts.SyntaxKind.ImportKeyword||n.expression.getText(tree)==='require')?
        n.arguments[0]:undefined
    if(spec&&ts.isStringLiteralLike(spec)){
      const dep=spec.text.startsWith('.')?posix.join(posix.dirname(file),spec.text):spec.text
      const invalid=file.startsWith('packages/')?/^(apps\/|@slidepilot\/agent(?:$|\/))/.test(dep):
        /^apps\/agent\/src\/(project|agent|index|chat|candidate|orchestrator)(\.|$)/.test(dep)||dep==='@slidepilot/agent'
      if(invalid)hits.push(file+':'+(tree.getLineAndCharacterOfPosition(spec.getStart()).line+1)+' '+dep)
    }
    ts.forEachChild(n,visit)
  }
  visit(tree)
  return hits
}

test('语法树定位反向依赖，包括重导出和动态导入',()=>{
  const shared='packages/slide-ir/src/index.ts', model='apps/agent/src/model.ts'
  assert.deepEqual(violations(shared,"import {z} from 'zod'\nexport * from '../../../apps/agent/src/chat.ts'"),
    [shared+':2 apps/agent/src/chat.ts'])
  assert.deepEqual(violations(model,"import('./project.ts')"),[model+':1 apps/agent/src/project.ts'])
  assert.deepEqual(violations(model,"import {parse} from './protocol.ts'"),[])
})

test('共享协议独立于应用，模型适配器不依赖项目写入层',()=>{
  const root=new URL('../../../',import.meta.url)
  const dir='packages/slide-ir/src/'
  const files=readdirSync(new URL(dir,root),{recursive:true,encoding:'utf8'}).filter(f=>f.endsWith('.ts')).map(f=>dir+f.replaceAll('\\','/'))
  files.push('apps/agent/src/model.ts')
  assert.deepEqual(files.flatMap(f=>violations(f,readFileSync(new URL(f,root),'utf8'))),[])
})
