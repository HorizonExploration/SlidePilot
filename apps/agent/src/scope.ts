import {z} from 'zod'
import {content,requireValid,type Operation} from './protocol.ts'
import type {Ask} from './model.ts'
import {preservesText} from './editor.ts'

const fields=content['card-grid'].shape.items.element.shape
const clarify=z.strictObject({clarify:z.literal(true)})

// The model receives one field, never a list of siblings or an address to write.
export async function proposeCardText(ask:Ask,instruction:string,slideTitle:string,
  card:{title:string,body:string},blockId:string,itemIndex:number):Promise<Operation[]>{
  const protectedField=/(?:不(?:要|许|得|用|能|需)?|勿|别|禁止|无需).{0,6}(?:改|动|写|编辑|替换)|(?:保留|保持).{0,5}(?:标题|正文)|(?:标题|正文).{0,4}(?:不变|保持原样)/u
  requireValid(!preservesText(instruction)&&!protectedField.test(instruction),'OUT_OF_SCOPE','要求保持原文时不能改写卡片')
  requireValid(!/(?:[一二三两123]列|列数|加粗|整组|所有卡片|全部卡片)/u.test(instruction),
    'NEEDS_CLARIFICATION','是否要改为操作整个卡片组？')
  const title=/标题|题目|title/iu.test(instruction)
  const body=/正文|描述|body/iu.test(instruction)
  requireValid(title!==body,'NEEDS_CLARIFICATION','请明确修改卡片标题还是正文')
  const field=title?'title':'body'
  const context=title?'body':'title'
  const schema=z.union([z.strictObject({[field]:fields[field]}),clarify])
  const proposal=await ask('edit',
    '只改写 writable 中的字段。原样保留数字、单位和指标含义。返回仅含该字段的新值，无法确定时返回 {"clarify":true}。',
    {instruction,writable:{[field]:card[field]},readOnly:{[context]:card[context],slideTitle},allowedFields:[field]},schema)
  requireValid(!('clarify' in proposal),'NEEDS_CLARIFICATION','请补充具体改写要求')
  return [{op:'setText',blockId,itemIndex,field,text:proposal[field]!}]
}
