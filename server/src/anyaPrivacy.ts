import { z } from 'zod';
import { CORE_QUESTIONS, EXTRA_QUESTIONS } from './profile/questionnaire';

// No free-form profile answers. Match only fixed choices from the server catalogue.
const interests = new Set([
  ...[...CORE_QUESTIONS, ...EXTRA_QUESTIONS]
    .filter(q => ['activities','topics','restStyles','wants','offers'].includes(q.key))
    .flatMap(q => q.options),
  'прогулки','кофе и бары','выставки и кино','вылазки на природу','настолки','спорт','свои идеи'
]);
export function publicInterests(...groups: (string[] | undefined)[]) {
  return [...new Set(groups.flatMap(g => Array.isArray(g) ? g : []).filter(v => interests.has(v)))].slice(0, 6);
}

// Only for text explicitly entered into the assistant, never a whole profile.
// Best effort: natural language may still identify its author.
export function assistantText(text: string, names: (string | undefined)[] = []) {
  let clean = text.replace(/(?:https?:\/\/|www\.|t\.me\/)\S+|\S+@\S+|@[\p{L}\d_]+|\+?\d[\d\s().-]{3,}\d/giu, '…');
  for (const name of names) {
    if (!name?.trim()) continue;
    clean = clean.replace(new RegExp(name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu'), '…');
  }
  return clean;
}

type Candidate = { telegramId: number; firstName: string; sharedGoals: string[]; sharedDetails?: string[] };
type TipContext = {
  stage: string; goals: string[]; myHighlights?: string[];
  cityIgnited: boolean; hasLocalDiscounts: boolean; hasOwnPhoto: boolean; hasBio: boolean;
  hasQuestionnaire: boolean; hasActiveWish: boolean; isProfileActive: boolean;
  incomingWaves: number; sentLikesCount: number; matchesCount: number;
  pendingAnyaNote?: { peerId: number; peerName: string } | null;
  silentMatch: Candidate | null; warmMatchToMeet: Candidate | null;
  upcomingEvents: {id:string; title:string; matchesMyGoals:boolean; welcomesSolo?:boolean; friendGoingName?:string}[];
};

export function tipRequest(s: TipContext) {
  // Per-request handles. The mapping is never serialized or shared between users.
  const targets = new Map<string,{action:string; id:string; label:string}>();
  function add(alias:string, action:string, id:string|number, label:string) {
    targets.set(alias, {action, id:String(id), label});
    return alias;
  }
  function peer(c: Candidate | null, alias:string) {
    return c ? {targetId:add(alias,'open_chat',c.telegramId,c.firstName),
      interests:publicInterests(c.sharedGoals,c.sharedDetails)} : undefined;
  }
  const user = {
    stage:s.stage, goals:publicInterests(s.goals,s.myHighlights), cityIgnited:s.cityIgnited,
    hasLocalDiscounts:s.hasLocalDiscounts, hasOwnPhoto:s.hasOwnPhoto, hasBio:s.hasBio,
    hasQuestionnaire:s.hasQuestionnaire, hasActiveWish:s.hasActiveWish, isProfileActive:s.isProfileActive,
    hasWaves:s.incomingWaves>0, hasExperience:s.sentLikesCount>0 || s.matchesCount>0,
    pendingAnyaNote:s.pendingAnyaNote ? {targetId:add('note','open_chat',s.pendingAnyaNote.peerId,s.pendingAnyaNote.peerName)} : undefined,
    silentMatch:peer(s.silentMatch,'newChat'), warmMatchToMeet:peer(s.warmMatchToMeet,'knownChat'),
    upcomingEvents:s.upcomingEvents.map((e,i)=>({
      targetId:add('event'+i,'open_events',e.id,e.title), matchesMyGoals:e.matchesMyGoals,
      welcomesSolo:e.welcomesSolo, friendGoing:Boolean(e.friendGoingName)
    }))
  };
  return {user, resolve(action:string, alias?:string) {
    if (!alias) return action==='open_chat' ? null : {id:undefined,label:''};
    const t=targets.get(alias);
    return t?.action===action ? t : null;
  }};
}

// Fail closed at the single boundary shared by Gemini and Claude.
// A new field must be reviewed here, even if a caller spreads a complete record.
const list = z.array(z.string().refine(v => interests.has(v))).max(6);
const flag = z.boolean();
const chat = z.strictObject({
  mode:z.literal('friendship_first'), cityContext:z.strictObject({sameCity:flag, isBothMinsk:flag}),
  personA:list, personB:list
});
const schemas = {
  map_tip:z.strictObject({
    allowedActions:z.array(z.enum(['open_chat','open_waves','open_questionnaire','open_filters',
      'open_events','open_people','open_profile','open_wishes','open_games','open_places','open_share'])),
    user:z.strictObject({
      stage:z.enum(['newcomer','waving_no_matches','has_matches','active']), goals:list,
      cityIgnited:flag, hasLocalDiscounts:flag, hasOwnPhoto:flag, hasBio:flag, hasQuestionnaire:flag,
      hasActiveWish:flag, isProfileActive:flag, hasWaves:flag, hasExperience:flag,
      pendingAnyaNote:z.strictObject({targetId:z.literal('note')}).optional(),
      silentMatch:z.strictObject({targetId:z.literal('newChat'),interests:list}).optional(),
      warmMatchToMeet:z.strictObject({targetId:z.literal('knownChat'),interests:list}).optional(),
      upcomingEvents:z.array(z.strictObject({targetId:z.string().regex(/^event[01]$/),matchesMyGoals:flag,
        welcomesSolo:flag.optional(),friendGoing:flag})).max(2)
    })
  }),
  chat_opening:chat.extend({phase:z.literal('opening')}),
  chat_followup:chat.extend({phase:z.literal('followup'),sameChoice:flag}),
  threads_post:z.strictObject({mode:z.enum(['meetup','city']),mood:z.enum(['interests','humor','ignite','question']),
    cityName:z.literal('{city}'),inCity:z.literal('{inCity}'),cityIgnited:flag,userGoals:list,variant:z.number().int().min(0).max(7),
    meetup:z.strictObject({title:z.literal('{title}'),when:z.enum(['','{when}']),location:z.enum(['','{where}'])}).optional()}),
  anya_plaster:z.strictObject({interests:list,interview:z.strictObject({friendAnswer:z.string().max(600),vibeAnswer:z.string().max(600)})}),
  anya_plaster_ask:z.strictObject({question:z.string().max(260),target:z.strictObject({interests:list})})
};
export type AnyaAiFeature = keyof typeof schemas;
export function approvedPayload(feature: AnyaAiFeature, input: unknown) {
  const validated = schemas[feature]?.safeParse(input);
  return validated?.success ? validated.data : null;
}
