export async function handle(request, env, http = fetch) {
  const {BOT_TOKEN:token, TG_OWNER_ID:owner, TG_WEBHOOK_SECRET:secret,
    NEXUS_OWNER_ID:uid, SUPABASE_URL:url, TG_PUBLISHABLE_KEY:key, TG_OWNER_JWT:jwt,NEXUS_ORIGIN:site='https://nexusosv1.vercel.app'}=env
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
  let text='NEXUS OS • Главное меню\nВыбери действие.'
  if(cmd==='/status'||buttons[0].includes(cmd)){
    if(!jwt || !uid || !key) text='Сводка недоступна. Доступ бота к проектам и задачам ещё не настроен.'
    else try {
      if(!jwt || !url || !key?.startsWith('sb_publishable_') ||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(uid||''))throw Error()
      async function read(path,count=false){
        const r=await http(url+'/rest/v1/'+path,{method:count?'HEAD':'GET',
          headers:{apikey:key,Authorization:'Bearer '+jwt,Prefer:'count=exact'},signal:AbortSignal.timeout(3000)})
        if(!r.ok)throw Error()
        if(!count)return r.json()
        const n=r.headers.get('content-range')?.split('/').pop()
        if(!/^\d+$/.test(n||''))throw Error()
        return n
      }
      const profiles=await read('profiles?select=id&active=eq.true&id=eq.'+uid)
      if(profiles.length!==1||profiles[0].id!==uid) return reply(200)
      const spaces=await read('workspaces?select=id&owner_id=eq.'+uid+'&limit=2')
      if(spaces.length!==1||!/^[a-f0-9-]{36}$/i.test(spaces[0].id))throw Error()
      const [p,t]=await Promise.all(['projects','tasks'].map(table=>read(table+'?select=id&workspace_id=eq.'+spaces[0].id,true)))
      text='NEXUS OS • Сводка\nПроектов всего — '+p+'\nЗадач всего — '+t+'\nSupabase доступна'
    }catch{text='Сводка недоступна. Проверь связь с Supabase и настройки владельца.'}
  }else if(cmd==='/web'||cmd===buttons[1][0]){
    text=site && /^https:\/\/[a-z0-9.-]+\/?$/i.test(site)?site:'Адрес сайта ещё не настроен.'
  }else if(!['/start','/menu'].includes(cmd)){
    text='NEXUS OS • S1\n/menu — меню\n/status — все проекты и задачи в цифрах\n/web — открыть сайт\n/help — справка'
  }
  try{
    const r=await http('https://api.telegram.org/bot'+token+'/sendMessage',{method:'POST',
      headers:{'Content-Type':'application/json'},signal:AbortSignal.timeout(5000),
      body:JSON.stringify({chat_id:owner,text,reply_markup:{keyboard,resize_keyboard:true}})})
    return reply(r.ok&&(await r.json()).ok?200:502)
  }catch{return reply(502)}
}
