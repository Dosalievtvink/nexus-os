import {handle} from './supabase/functions/nexus-telegram/core.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
const env={BOT_TOKEN:'fake',TG_OWNER_ID:'42',TG_WEBHOOK_SECRET:'x'.repeat(40),SUPABASE_ANON_KEY:'anon',SUPABASE_URL:'https://test.invalid'}
for(const [text,op,expected] of [['/add купить OLED','add','сохранена'],['/addadress Чуй 10 (офис)','addadress','сохранён'],['/addadress нет','','подпись'],['/addinst @EXAMPLE','addinst','Добавлено'],['/update old to new','updateinst','Обновлено'],['/updateinst old to new','updateinst','Обновлено'],['/deleteinst example','deleteinst','архиве'],['/readinst','readinst','@example'],['/task deadbeef тест','add','Создано'],['/add ошибка','add','Нет подтверждения'],['/addinst ..bad','','username']]){
test(text,async()=>{
 let sent,call
 await handle(new Request('https://example.org',{method:'POST',headers:{'x-telegram-bot-api-secret-token':env.TG_WEBHOOK_SECRET},body:JSON.stringify({message:{message_id:1,from:{id:42,is_bot:false},chat:{id:42,type:'private'},text}})}),env,async(url,o)=>{
 const body=JSON.parse(o.body)
 if(url.endsWith('sendMessage'))sent=body.text
 else{
 call=body
 assert.equal(url.endsWith('telegram_tasks'),text.startsWith('/task'))
 if(text.includes('ошибка'))return new Response(null,{status:500})
 }
 return Response.json({ok:true,items:['@example'],code:'deadbeef'})
 })
 assert.equal(call?.op||'',op)
 assert.ok(sent.includes(expected))
 if(op==='addadress')assert.deepEqual([call.a,call.b],['Чуй 10','офис'])
})
}
test('draft only',async()=>{
 const calls=[]
 await handle(new Request('https://example.org',{method:'POST',headers:{'x-telegram-bot-api-secret-token':env.TG_WEBHOOK_SECRET},body:JSON.stringify({message:{message_id:2,from:{id:42,is_bot:false},chat:{id:42,type:'private'},text:'/tosend @friend now hi & bye'}})}),env,async(url,o)=>{calls.push(JSON.parse(o.body));return Response.json({ok:true})})
 assert.equal(calls.length,1)
 assert.equal(calls[0].chat_id,'42')
 assert.equal(calls[0].reply_markup.inline_keyboard[0][0].url,'https://t.me/friend?text=hi%20%26%20bye')
})
