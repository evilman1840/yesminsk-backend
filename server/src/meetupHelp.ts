import { createHash } from 'crypto';
import { Express, Response } from 'express';
import { telegramAuthMiddleware, AuthenticatedRequest } from './middleware/telegramAuth';
import { User } from './models/User';
import { Event, IEvent, participantPending } from './models/Event';
import { freeSeats, joinAccountError, joinBlockReason } from './eventJoin';
import { eventAppPath, eventSummaryHtml } from './eventNotify';
import { sendWithButtons } from './wishes';
import { escapeHtml } from './utils/telegramNotify';
import { isAdmin } from './news';
import { analyticsEnabledFor } from './analytics';

export const greetings = ['Встречу у входа', 'Познакомлю со всеми', 'Объясню правила на месте', 'Можно прийти без компании'];
export const welcome = (value: unknown) => typeof value === 'string' && greetings.includes(value) ? value : '';
export function hostStats(ev: IEvent) {
  const people = ev.participants.filter(p => p.telegramId !== ev.creator.telegramId && !participantPending(ev,p));
  return {
    seen: ev.inviteViews?.length || 0, opened: ev.inviteOpens?.length || 0,
    joined: people.length, confirmed: people.filter(p => p.confirmedAt).length,
    attended: ev.attendanceAnsweredAt ? people.filter(p => !p.noShowAt).length : null
  };
}
const hour = 3600000;
export function reminderTime(start: number, now: number) {
  if (start - now <= 3 * hour) return 0;
  let at = start - (start - now > 24 * hour ? 24 : 3) * hour;
  const h = new Date(at + 3 * hour).getUTCHours();
  if (h < 9 || h >= 22) {
    const nextMorning = Math.floor((at + 3 * hour) / (24 * hour)) * 24 * hour + (h >= 22 ? 30 : 6) * hour;
    at = nextMorning < start - 30 * 60000 ? nextMorning : nextMorning - 12 * hour;
  }
  return at > now ? at : 0;
}
async function allowed(ev: IEvent, id: number) {
  const me = await User.findOne({telegramId:id}).lean();
  const host = ev.creator.telegramId;
  if (!me || joinAccountError(me) || me.hiddenEvents?.includes(String(ev._id)) || me.blockedUsers?.includes(host)
    || host === id || ev.participants.some(p=>p.telegramId === id) || joinBlockReason(ev,me,id)
    || await User.exists({telegramId:host,$or:[{blockedUsers:id},{isBanned:true}]})) return null;
  return me;
}
export const exposureKey = (ev:IEvent,id:number) => (id%10===0?'bundle:':'single:')+createHash('sha256').update(String(ev._id)+':'+id).digest('hex');
export function setupMeetupHelp(app: Express) {
  // Only aggregated results leave the server. Compare attendance only on events where hosts answered.
  app.get('/api/admin/meetup-invitations',telegramAuthMiddleware as any,async(req:AuthenticatedRequest,res:Response)=>{
    if(!isAdmin(req.telegramUser!.id)) return res.sendStatus(403);
    try {
      const row=()=>({views:0,opens:0,likes:0,joined:0,confirmed:0,viewsWithAttendance:0,attended:0});
      const single=row(),bundle=row();
      const since=new Date(Date.now()-30*24*hour);
      const events=await Event.find({dateTime:{$gte:since,$lt:new Date()},isActive:true,'inviteViews.0':{$exists:true}})
        .select('inviteViews inviteOpens likedBy participants creator byRequest attendanceAnsweredAt dateTime');
      for(const ev of events) {
        const views=new Set(ev.inviteViews);
        for(const [name,r] of [['single',single],['bundle',bundle]] as const) {
          const n=[...views].filter(k=>k.startsWith(name+':')).length;
          r.views+=n;
          r.opens+=ev.inviteOpens?.filter(k=>k.startsWith(name+':')).length||0;
          if(ev.attendanceAnsweredAt) r.viewsWithAttendance+=n;
          const exposed=(id:number)=>views.has(exposureKey(ev,id)) && (id%10===0)===(name==='bundle');
          r.likes+=ev.likedBy?.filter(exposed).length||0;
          for(const p of ev.participants.filter(p=>exposed(p.telegramId)&&!participantPending(ev,p))) {
            r.joined++;
            if(p.confirmedAt)r.confirmed++;
            if(ev.attendanceAnsweredAt && !p.noShowAt)r.attended++;
          }
        }
      }
      const newHosts=await Event.aggregate([
        {$match:{'creator.telegramId':{$gt:0},isActive:true,dateTime:{$lt:new Date()}}},
        {$group:{_id:'$creator.telegramId',first:{$min:'$dateTime'},count:{$sum:1}}},
        {$match:{first:{$gte:since}}}
      ]);
      res.json({single,bundle,newHosts:newHosts.length,repeated:newHosts.filter(h=>h.count>1).length});
    } catch {res.sendStatus(500);}
  });
  app.post('/api/events/:id/interest', telegramAuthMiddleware as any, async (req: AuthenticatedRequest,res: Response) => {
    try {
      const id = req.telegramUser!.id;
      const { action } = req.body || {};
      if (!/^[a-f0-9]{24}$/i.test(String(req.params.id))) return res.sendStatus(400);
      const query = { _id:req.params.id, isActive:true, stopWordsHold:{$ne:true}, dateTime:{$gt:new Date()} };
      if (action === 'off') {
        await Event.updateOne({_id:req.params.id,'watchers.id':id},{$inc:{__v:1},$pull:{ watchers:{id} }});
        return res.json({watch:null});
      }
      const ev = await Event.findOne(query);
      if (!ev) return res.sendStatus(404);
      const me = await allowed(ev,id);
      if (!me) return res.sendStatus(403);
      if (action === 'view' || action === 'open') {
        if (analyticsEnabledFor(me) && ev.category !== 'support' && !ev.tags?.includes('empaths')) {
          const key = exposureKey(ev,id);
          await Event.updateOne(query,{$addToSet:{inviteViews:key,...(action === 'open' ? {inviteOpens:key} : {})}});
        }
        return res.json({ok:true});
      }
      const full = freeSeats(ev) <= 0;
      const at = reminderTime(+ev.dateTime,Date.now());
      if (action === 'seat' ? !full : action !== 'remind' || full || !ev.likedBy?.includes(id) || !at) return res.sendStatus(409);
      const result = await Event.updateOne({...query, __v:ev.__v, dateTime:ev.dateTime,'participants.telegramId':{$ne:id},'watchers.id':{$ne:id},...(action==='remind'?{likedBy:id}:{})},
        {$inc:{__v:1},$push:{watchers:{id,kind:action,at:new Date(action==='seat'?Date.now():at)}}});
      if (!result.modifiedCount) return res.sendStatus(409);
      res.json({watch:action,at});
    } catch { res.status(500).json({error:'Не удалось сохранить выбор'}); }
  });
}
let running = false;
export async function processMeetupWatches(now = new Date()) {
  const h = new Date(+now+3*hour).getUTCHours();
  if (running || h<9 || h>=22 || !process.env.TELEGRAM_BOT_TOKEN || !process.env.MINI_APP_URL) return;
  running=true;
  try {
    const query = { isActive:true,stopWordsHold:{$ne:true},dateTime:{$gt:now},'watchers.at':{$lte:now} };
    for await (const ev of Event.find(query).cursor()) {
      const full = freeSeats(ev)<=0;
      for (const w of ev.watchers || []) {
        const seat = w.kind==='seat';
        if (w.at>now || (seat && (full || Number(ev.seatPingAt || 0)>+now-15*60000))) continue;
        const me=await allowed(ev,w.id);
        const send = me && me.canMessage!==false && +ev.dateTime>+now && (seat || (!full && ev.likedBy?.includes(w.id)));
        // Claim before sending so concurrent Render workers cannot double-notify.
        const claim=await Event.updateOne({...query,_id:ev._id,dateTime:ev.dateTime,updatedAt:ev.updatedAt,
          watchers:{$elemMatch:{id:w.id,kind:w.kind,at:w.at}}},
          {$inc:{__v:1},$pull:{watchers:{id:w.id}},...(seat && send ? {$set:{seatPingAt:now}}:{})});
        if (!claim.modifiedCount) break;
        if (send) {
          const name=escapeHtml(me.firstName.split(' ')[0]);
          await sendWithButtons(w.id, name+', '+(seat?'освободилось место!':'напоминаю о сходке из избранного.')+'\n\n'+eventSummaryHtml(ev)+'\nСобирает '+escapeHtml(ev.creator.name)+'\nТы пока не в списке. Проверь места и запишись в приложении.',[[{text:'Посмотреть сходку',path:eventAppPath(ev)}]]);
        }
        break;
      }
    }
  } finally { running=false; }
}
export function startMeetupHelp() {
  setInterval(()=>void processMeetupWatches().catch(()=>console.warn('Ошибка проверки напоминаний сходок')),60000);
}
