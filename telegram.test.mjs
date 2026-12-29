import {handle} from './supabase/functions/nexus-telegram/core.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
const id='12345678-0000-0000-0000-000000000000'
const env={BOT_TOKEN:'fake',TG_OWNER_ID:'42',TG_WEBHOOK_SECRET:'a'.repeat(40),NEXUS_OWNER_ID:id,SUPABASE_URL:'https://test.invalid',TG_OWNER_JWT:'session',TG_PUBLISHABLE_KEY:'sb_publishable_fake'}
for(const [name,text,user,type,secret,status,expected] of [
 ['secret','/start',42,'private','bad',403],
 ['guest','/status',33,'private',null,200],
 ['group','/menu',42,'group',null,200],
 ['menu','/start',42,'private',null,200,'Главное меню'],
 ['website','/web',42,'private',null,200,'https://nexusosv1.vercel.app'],
 ['counts','📊 Сводка',42,'private',null,200,'Задач всего — 3'],
 ['failure','/status',42,'private',null,200,'недоступна']
])test(name,async()=>{
 let calls=0,sent=''
 const req=new Request('https://test.invalid',{method:'POST',headers:{'x-telegram-bot-api-secret-token':secret??env.TG_WEBHOOK_SECRET},body:JSON.stringify({message:{from:{id:user,is_bot:false},chat:{type,id:user},text}})})
 const res=await handle(req,env,async(url,o)=>{
   calls++
   if(url.includes('sendMessage')){sent=JSON.parse(o.body).text;return Response.json({ok:true})}
   assert.equal(o.headers.Authorization,'Bearer session')
   if(name==='failure')throw Error()
   if(o.method==='HEAD')return new Response(null,{headers:{'content-range':'0-2/3'}})
   return Response.json([{id}])
 })
 assert.equal(res.status,status)
 if(expected)assert.ok(sent.includes(expected));else assert.equal(calls,0)
})
for(const old of ['', 'https://other.invalid'])test('setup '+old,async()=>{
 let current=old, writes=0
 const req=new Request('https://test.invalid',{method:'POST',headers:{'x-telegram-bot-api-secret-token':env.TG_WEBHOOK_SECRET},body:'{"action":"setup"}'})
 const r=await handle(req,{...env,SUPABASE_URL:'https://wcxrudhuoynchmcqxskz.supabase.co'},async(u,o)=>{
   if(u.endsWith('/setWebhook')){writes++;current=JSON.parse(o.body).url}
   return Response.json({ok:true,result:{username:'nexuskgBot',url:current}})
 })
 assert.equal(r.status,old?409:200)
 assert.equal(writes,old?0:1)
})
