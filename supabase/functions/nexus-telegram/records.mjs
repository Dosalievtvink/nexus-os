const username=s=>s?.trim().replace(/^@/,'').toLowerCase()
const valid=s=>!!s&&/^(?!\.)(?!.*\.\.)(?!.*\.$)[a-z0-9_.]{1,30}$/.test(s)
export async function record(msg,env,http,derive){
  const [,command,raw='']=msg.text.trim().match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/)||[]
  const op=command==='update'?'updateinst':command
  let a=raw.trim(),b=''
  if(op==='add'){
    if(!a||a.length>3000)return '/add текст (до 3000 символов)'
  }else if(op==='addadress'){
    const match=a.match(/^(.+?)\s*\(([^()]+)\)$/)
    if(match){a=match[1].trim();b=match[2].trim()}
    if(!a||a.length>120||!b||b.length>120||/[\x00-\x1f\x7f]/.test(a+b))return '/addadress адрес (подпись)'
  }else if(op==='readinst'){
    a=a||'1'
    if(!/^[1-9]\d{0,4}$/.test(a))return '/readinst 1'
  }else if(op==='updateinst'){
    const pair=a.split(/\s+to\s+/i).map(username)
    if(pair.length!==2||!pair.every(valid))return '/updateinst old to new'
    ;[a,b]=pair
  }else if(['addinst','deleteinst'].includes(op)){
    a=username(a)
    if(!valid(a))return '/'+op+' username'
  }else return 'Проверь команду.'
  try{
    const key=env.SUPABASE_ANON_KEY
    const r=await http(env.SUPABASE_URL+'/rest/v1/rpc/telegram_records',{method:'POST',redirect:'error',signal:AbortSignal.timeout(5000),headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({access_key:await derive(env,'records'),op,a,b,seq:msg.message_id})})
    if(!r.ok)throw Error()
    const res=await r.json()
    if(res?.error==='exists')return 'Уже в списке.'
    if(res?.error==='missing')return 'Аккаунт не найден.'
    if(res?.ok!==true)throw Error()
    if(op==='readinst')return res.items.length?res.items.join('\n')+(res.more?'\n/readinst '+(+a+1):''):'Список пуст.'
    return {add:'Заметка сохранена.',addadress:'Адрес сохранён.',addinst:'Добавлено.',deleteinst:'В архиве.',updateinst:'Обновлено.'}[op]
  }catch{return 'Нет подтверждения от базы.'}
}
