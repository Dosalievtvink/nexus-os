import {tasks} from './supabase/functions/nexus-telegram/tasks.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
for(const [text,expected,count] of [['/add deadbeef Тест','Создано',1],['/done deadbeef','закрыта',1],['/add deadbeef','название',0],['/done 123','код',0],['/tasks 2','/tasks 3',1],['/projects','/add',1],['/add deadbeef '+'я'.repeat(121),'120',0]])test(text.slice(0,25),async()=>{
 let n=0
 const s=await tasks({text,message_id:8},{},async(u,o)=>{
 n++
 const p=JSON.parse(o.body)
 assert.equal(p.access_key,'tasks')
 if(p.op==='add')assert.equal(p.seq,8)
 return Response.json({ok:true,code:'deadbeef',items:[{code:'deadbeef',title:'Тест'}],more:true})
 },(_,scope)=>scope)
 assert.ok(s.includes(expected));assert.equal(n,count)
})
