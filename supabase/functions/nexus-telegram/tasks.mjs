export async function tasks(message,env,http,derive) {
  let [cmd,...args]=message.text.trim().split(/\s+/)
  cmd=cmd.split('@')[0].slice(1)
  const list=['tasks','projects'].includes(cmd)
  const code=args[0]?.toLowerCase()
  const title=args.slice(1).join(' ')
  const page=Number(args[0]??1)
  if(list && (args.length>1||!Number.isInteger(page)||page<1||page>1000))return '/'+cmd+' 1'
  if(!list && (!/^[0-9a-f]{8}$/.test(code||'') || (cmd==='add'?(!title||title.length>120||/[\x00-\x1f\x7f]/.test(title)):args.length!==1)))
    return cmd==='add'?'/task код_проекта название (до 120 символов)':'/done код_задачи'
  if(!list && (!Number.isSafeInteger(message.message_id)||message.message_id<1))return 'Команда недоступна.'
  try {
    const key=env.SUPABASE_ANON_KEY
    const r=await http(env.SUPABASE_URL+'/rest/v1/rpc/telegram_tasks',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5500),
      headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},
      body:JSON.stringify({access_key:await derive(env,'tasks'),op:cmd,code:list?'':code,label:list?'':title,seq:list?page:message.message_id})})
    if(!r.ok)throw Error()
    const data=await r.json()
    if(data?.error)return 'Проверь код в '+(cmd==='add'?'/projects':'/tasks')
    if(!list){
      if(!data?.ok)throw Error()
      return cmd==='add'?'Создано · '+data.code:'Задача закрыта.'
    }
    if(!Array.isArray(data?.items))throw Error()
    if(!data.items.length)return page>1?'Список закончился.':cmd==='tasks'?'Нет открытых задач.':'Нет проектов.'
    return data.items.map(i=>i.code+' · '+i.title).join('\n')+'\n\n'+(cmd==='tasks'?'/done код_задачи':'/task код_проекта название')+(data.more?'\n/'+cmd+' '+(page+1):'')
  }catch{return list?'Список недоступен.':'Статус неизвестен. Проверь /tasks.'}
}

