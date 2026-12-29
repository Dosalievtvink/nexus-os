import {record} from './records.mjs'
import {tasks as manageTasks} from './tasks.mjs'
export async function summaryKey({BOT_TOKEN,TG_WEBHOOK_SECRET,TG_OWNER_ID},scope="summary") {
  const utf=new TextEncoder()
  const k=await crypto.subtle.importKey('raw',utf.encode(BOT_TOKEN),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const signed=await crypto.subtle.sign('HMAC',k,utf.encode('nexus.'+scope+'.v1/'+TG_OWNER_ID+'/'+TG_WEBHOOK_SECRET))
  return Array.from(new Uint8Array(signed),b=>b.toString(16).padStart(2,'0')).join('')
}
export async function handle(request, env, http = fetch) {
  const {BOT_TOKEN:token, TG_OWNER_ID:owner, TG_WEBHOOK_SECRET:secret,
    SUPABASE_URL:url, SUPABASE_ANON_KEY:key,NEXUS_ORIGIN:site='https://nexusosv1.vercel.app'}=env
  const reply = status => new Response(null,{status})
  if(request.method!=='POST') return reply(405)
  if(!token || !/^[1-9]\d+$/.test(owner||'') ||
    !/^[a-zA-Z0-9_-]{32,256}$/.test(secret||'')) return reply(503)
  if(request.headers.get('x-telegram-bot-api-secret-token')!==secret) return reply(403)
  const update=await request.json().catch(()=>null)
  if(update?.action==='setup' && !update.update_id){
    const target='https://wcxrudhuoynchmcqxskz.supabase.co/functions/v1/nexus-telegram'
    async function api(method,data={}){
      const r=await http('https://api.telegram.org/bot'+token+'/'+method,{
        method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify(data),signal:AbortSignal.timeout(5000)})
      if(!r.ok)throw Error()
      const body=await r.json()
      if(!body.ok)throw Error()
      return body.result
    }
    try{
      if(url!==target.split('/functions')[0] || (await api('getMe')).username?.toLowerCase()!=='nexuskgbot')return reply(409)
      const old=(await api('getWebhookInfo')).url
      if(old!=='' && old!==target)return reply(409)
      await api('setWebhook',{url:target,secret_token:secret,allowed_updates:['message']})
      return (await api('getWebhookInfo')).url===target?Response.json({connected:true}):reply(502)
    }catch{return reply(502)}
  }
  const msg=update?.message
  if(msg?.chat?.type!=='private'||msg.from?.is_bot!==false||String(msg.from.id)!==owner||
     String(msg.chat.id)!==owner||typeof msg.text!=='string') return reply(200)
  const cmd=msg.text.split(/[@\s]/)[0]
  const action=cmd==='📋'?'/tasks':cmd==='📁'?'/projects':cmd
  const buttons=[['📊','🔄'],['🌐','ℹ️']]
  const keyboard=[['📊 Сводка','🔄 Обновить'],['📋 Задачи','📁 Проекты'],['🌐 NEXUS OS','ℹ️ Помощь']]
  const base=/^https:\/\/[a-z0-9.-]+\/?$/i.test(site)?site.replace(/\/$/,''):''
  const links=(...rows)=>({inline_keyboard:rows.map(row=>row.map(([text,path])=>({text,url:base+path})))})
  const sections=[['Задачи','/tasks'],['Проекты','/projects']]
  let markup={keyboard,resize_keyboard:true}
  let text='NEXUS OS • Главное меню'
  if(cmd==='/status'||buttons[0].includes(cmd)){
    try {
      if(!key || !url)throw Error()
      const response=await http(url+'/rest/v1/rpc/telegram_summary',{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),
        headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
        body:JSON.stringify({access_key:await summaryKey(env)})
      })
      if(!response.ok)throw Error()
      const {projects,tasks}=await response.json()
      if(![projects,tasks].every(n=>Number.isSafeInteger(n)&&n>=0))throw Error()
      if(base)markup=links(sections)
      const time=new Intl.DateTimeFormat('ru-RU',{timeZone:'Asia/Bishkek',hour:'2-digit',minute:'2-digit'}).format(new Date())
      text='Проектов — '+projects+'\nЗадач — '+tasks+'\n'+time+' · Бишкек'
    }catch{text='Сводка недоступна.'}
  }else if(cmd==='/web'||cmd===buttons[1][0]){
    text=base||'Сайт недоступен.'
    if(base)markup=links([['Открыть NEXUS OS','/dashboard']],sections,[['Лаборатория','/engineering'],['Арсенал','/arsenal']])
  }else if(cmd==='/tosend'){
    const parts=msg.text.trim().match(/^\/tosend(?:@\w+)?\s+@([a-zA-Z][a-zA-Z0-9_]{3,31})\s+now\s+([\s\S]+)$/i)
    if(!parts||encodeURIComponent(parts[2]).length>1600)text='/tosend @username now короткий текст'
    else{
      text='Черновик для @'+parts[1]+'. Подтверди отправку в чате.'
      markup={inline_keyboard:[[{text:'Открыть черновик',url:'https://t.me/'+parts[1]+'?text='+encodeURIComponent(parts[2])}]]}
    }
  }else if(['/add','/addadress','/addinst','/deleteinst','/readinst','/updateinst','/update'].includes(cmd)){
    text=await record(msg,env,http,summaryKey)
  }else if(['/tasks','/projects','/task','/done'].includes(action)){
    text=await manageTasks(action==='/task'?{...msg,text:msg.text.replace(/^\/task/,'/add')}:action===cmd?msg:{...msg,text:action},env,http,summaryKey)
    if(base && ['/tasks','/projects'].includes(action)){
      const name=action==='/tasks'?'задачи':'проекты'
      markup=links([['Открыть '+name,action],['＋ Создать на сайте',action+'?new=1']])
    }
  }else if(!['/start','/menu'].includes(cmd)){
    text='/add текст\n/addadress адрес (подпись)\n/addinst username\n/readinst\n/updateinst old to new\n/deleteinst username\n/tosend @username now текст\n/status — сводка\n/tasks — задачи\n/projects — проекты\n/task код_проекта название — создать задачу\n/done код_задачи — завершить\n/web — разделы\n/menu — меню'
  }
  try{
    const r=await http('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',
      headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
      body:JSON.stringify({chat_id:owner,text,link_preview_options:{is_disabled:true},reply_markup:markup})})
    return reply(r.ok&&(await r.json()).ok?200:502)
  }catch{return reply(502)}
}

