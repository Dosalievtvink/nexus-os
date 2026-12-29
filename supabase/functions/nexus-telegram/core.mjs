export async function summaryKey({BOT_TOKEN,TG_WEBHOOK_SECRET,TG_OWNER_ID}) {
  const utf=new TextEncoder()
  const k=await crypto.subtle.importKey('raw',utf.encode(BOT_TOKEN),{name:'HMAC',hash:'SHA-256'},false,['sign'])
  const signed=await crypto.subtle.sign('HMAC',k,utf.encode('nexus.summary.v1/'+TG_OWNER_ID+'/'+TG_WEBHOOK_SECRET))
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
  const buttons=[['📊','🔄'],['🌐','ℹ️']]
  const keyboard=[['📊 Сводка','🔄 Обновить'],['🌐 NEXUS OS','ℹ️ Помощь']]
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
      text='Проектов — '+projects+'\nЗадач — '+tasks
    }catch{text='Сводка недоступна.'}
  }else if(cmd==='/web'||cmd===buttons[1][0]){
    text=site && /^https:\/\/[a-z0-9.-]+\/?$/i.test(site)?site:'Адрес сайта ещё не настроен.'
  }else if(!['/start','/menu'].includes(cmd)){
    text='NEXUS OS\n/menu — меню\n/status — все проекты и задачи в цифрах\n/web — открыть сайт\n/help — справка'
  }
  try{
    const r=await http('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',
      headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
      body:JSON.stringify({chat_id:owner,text,reply_markup:{keyboard,resize_keyboard:true}})})
    return reply(r.ok&&(await r.json()).ok?200:502)
  }catch{return reply(502)}
}
